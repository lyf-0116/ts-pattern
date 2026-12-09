/**
 * @module
 * @private
 * @internal
 */

import * as symbols from './symbols';
import { SelectionType } from '../types/FindSelected';
import { Pattern, Matcher, MatcherType, AnyMatcher } from '../types/Pattern';

// @internal
export const isObject = (value: unknown): value is Object =>
  Boolean(value && typeof value === 'object');

//   @internal
export const isMatcher = (
  x: unknown
): x is Matcher<unknown, unknown, MatcherType, SelectionType> => {
  const pattern = x as Matcher<unknown, unknown, MatcherType, SelectionType>;
  return pattern && !!pattern[symbols.matcher];
};

// @internal
const isOptionalPattern = (
  x: unknown
): x is Matcher<unknown, unknown, 'optional', SelectionType> => {
  return isMatcher(x) && x[symbols.matcher]().matcherType === 'optional';
};

// tells us if the value matches a given pattern.
// @internal
export const matchPattern = (
  pattern: any,
  value: any,
  select: (key: string, value: unknown) => void
): boolean => {
  if (isMatcher(pattern)) {
    const matcher = pattern[symbols.matcher]();
    // An `optional` slot represents a value that may be absent or explicitly
    // empty. Treat an explicit `null` the same as a missing/`undefined` slot
    // so legacy configs writing `null` keep entering the optional branch.
    const matchValue =
      matcher.matcherType === 'optional' && value === null ? undefined : value;
    const { matched, selections } = matcher.match(matchValue);
    if (matched && selections) {
      Object.keys(selections).forEach((key) => select(key, selections[key]));
    }
    return matched;
  }

  if (isObject(pattern)) {
    if (!isObject(value)) return false;

    // Tuple pattern
    if (Array.isArray(pattern)) {
      if (!Array.isArray(value)) return false;
      let startPatterns = [];
      let endPatterns = [];
      let variadicPatterns: AnyMatcher[] = [];

      for (const i of pattern.keys()) {
        const subpattern = pattern[i];
        if (isMatcher(subpattern) && subpattern[symbols.isVariadic]) {
          variadicPatterns.push(subpattern);
        } else if (variadicPatterns.length) {
          endPatterns.push(subpattern);
        } else {
          startPatterns.push(subpattern);
        }
      }

      if (variadicPatterns.length) {
        if (variadicPatterns.length > 1) {
          throw new Error(
            `Pattern error: Using \`...P.array(...)\` several times in a single pattern is not allowed.`
          );
        }

        return matchVariadicTuple({
          value,
          startPatterns,
          endPatterns,
          variadicPattern: variadicPatterns[0],
          select,
        });
      }

      return pattern.length === value.length
        ? pattern.every((subPattern, i) =>
            matchPattern(subPattern, value[i], select)
          )
        : false;
    }

    return Reflect.ownKeys(pattern).every((k): boolean => {
      const subPattern = pattern[k];

      return (
        (k in value || isOptionalPattern(subPattern)) &&
        matchPattern(subPattern, value[k], select)
      );
    });
  }

  return Object.is(value, pattern);
};

/**
 * Matches a tuple pattern containing a single variadic segment:
 *
 *   [startPatterns..., ...variadicPattern, endPatterns...]
 *
 * Fixed patterns in the trailing end segment that are `P.optional(...)`
 * matchers form an optional suffix (mirroring optional tuple elements in
 * TypeScript). Such slots may be absent, and each alignment attempt keeps
 * its selections in a local record so failed alignments don't leak bindings.
 */
// @internal
const matchVariadicTuple = ({
  value,
  startPatterns,
  endPatterns,
  variadicPattern,
  select,
}: {
  value: any[];
  startPatterns: any[];
  endPatterns: any[];
  variadicPattern: AnyMatcher;
  select: (key: string, value: unknown) => void;
}): boolean => {
  let optionalEndCount = 0;
  for (let i = endPatterns.length - 1; i >= 0; i--) {
    if (isOptionalPattern(endPatterns[i])) {
      optionalEndCount++;
    } else {
      break;
    }
  }
  const requiredEndCount = endPatterns.length - optionalEndCount;
  const startCount = startPatterns.length;
  const valueLength = value.length;

  const tryAlignment = (presentOptionalEnds: number) => {
    const endConsumed = requiredEndCount + presentOptionalEnds;
    if (valueLength < startCount + endConsumed) return null;

    const collected: Record<string, unknown> = {};
    const collect = (key: string, selectedValue: unknown) => {
      collected[key] = selectedValue;
    };

    const startValues = value.slice(0, startCount);
    const endStart = valueLength - endConsumed;
    const endValues = endConsumed === 0 ? [] : value.slice(endStart);
    const middleValues = value.slice(startCount, endStart);

    const startMatched = startPatterns.every((subPattern, i) =>
      matchPattern(subPattern, startValues[i], collect)
    );
    if (!startMatched) return null;

    const requiredEndMatched = endPatterns
      .slice(0, requiredEndCount)
      .every((subPattern, i) =>
        matchPattern(subPattern, endValues[i], collect)
      );
    if (!requiredEndMatched) return null;

    const presentOptionalPatterns = endPatterns.slice(
      requiredEndCount,
      requiredEndCount + presentOptionalEnds
    );
    const presentOptionalMatched = presentOptionalPatterns.every(
      (subPattern, i) =>
        matchPattern(subPattern, endValues[requiredEndCount + i], collect)
    );
    if (!presentOptionalMatched) return null;

    // Missing trailing optional slots are matched against `undefined`, which
    // makes the optional matcher register their selection keys as undefined.
    const absentOptionalPatterns = endPatterns.slice(
      requiredEndCount + presentOptionalEnds
    );
    const absentOptionalMatched = absentOptionalPatterns.every((subPattern) =>
      matchPattern(subPattern, undefined, collect)
    );
    if (!absentOptionalMatched) return null;

    const variadicMatched = matchPattern(
      variadicPattern,
      middleValues,
      collect
    );
    if (!variadicMatched) return null;

    return collected;
  };

  // Prefer the full alignment (every trailing slot present), preserving the
  // historical slicing and selection behavior, then let optional trailing
  // slots be absent one by one.
  for (
    let presentOptionalEnds = optionalEndCount;
    presentOptionalEnds >= 0;
    presentOptionalEnds--
  ) {
    const collected = tryAlignment(presentOptionalEnds);
    if (collected) {
      Object.keys(collected).forEach((key) => select(key, collected[key]));
      return true;
    }
  }

  return false;
};

// @internal
export const getSelectionKeys = (pattern: any): string[] => {
  if (isObject(pattern)) {
    if (isMatcher(pattern)) {
      return pattern[symbols.matcher]().getSelectionKeys?.() ?? [];
    }
    if (Array.isArray(pattern)) return flatMap(pattern, getSelectionKeys);
    return flatMap(Reflect.ownKeys(pattern), (key) =>
      getSelectionKeys(pattern[key])
    );
  }
  return [];
};

// @internal
export const flatMap = <a, b>(
  xs: readonly a[],
  f: (v: a) => readonly b[]
): b[] => xs.reduce<b[]>((acc, x) => acc.concat(f(x)), []);
