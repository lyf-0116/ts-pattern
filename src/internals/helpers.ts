/**
 * @module
 * @private
 * @internal
 */

import * as symbols from './symbols';
import { SelectionType } from '../types/FindSelected';
import { Pattern, Matcher, MatcherType, AnyMatcher } from '../types/Pattern';
import {
  createDiagnosticCollector,
  describePattern,
  formatDiagnosticValue,
  DiagnosticCollector,
} from './diagnostics';

// @internal
export const isObject = (value: unknown): value is Object =>
  Boolean(value && typeof value === 'object');

const hasOwnProperty = Object.prototype.hasOwnProperty;

const hasOwnKey = (value: unknown, key: PropertyKey): boolean =>
  isObject(value) && hasOwnProperty.call(value, key);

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
  select: (key: string, value: unknown) => void,
  context?: DiagnosticCollector
): boolean => {
  // Each pattern evaluation owns a private selection buffer. Selections made
  // by a prefix that later fails are only committed to the caller when this
  // whole pattern matches, so rejected candidates cannot leak into the next
  // alternative or branch.
  const bufferedSelections = new Map<string, unknown>();
  const bufferSelect = (key: string, selectedValue: unknown) => {
    bufferedSelections.set(key, selectedValue);
  };

  const matched = matchPatternInternal(
    pattern,
    value,
    bufferSelect,
    context ?? createDiagnosticCollector()
  );

  if (matched) {
    bufferedSelections.forEach((selectedValue, key) =>
      select(key, selectedValue)
    );
  }

  return matched;
};

function matchPatternInternal(
  pattern: any,
  value: any,
  select: (key: string, value: unknown) => void,
  context: DiagnosticCollector
): boolean {
  if (isMatcher(pattern)) {
    const matcher = pattern[symbols.matcher]();
    const { matched, selections } = matcher.match(value, context);
    if (matched && selections) {
      Object.keys(selections).forEach((key) => select(key, selections[key]));
    } else if (!matched) {
      context.record({
        reason: 'matcher-mismatch',
        message: `pattern ${describePattern(
          pattern
        )} did not match ${formatDiagnosticValue(value)}`,
        expected: pattern,
        actual: value,
      });
    }
    return matched;
  }

  if (isObject(pattern)) {
    if (!isObject(value)) {
      context.record({
        reason: 'type-mismatch',
        message: `expected an object but received ${formatDiagnosticValue(
          value
        )}`,
        expected: 'object',
        actual: value,
      });
      return false;
    }

    // Tuple pattern
    if (Array.isArray(pattern)) {
      if (!Array.isArray(value)) {
        context.record({
          reason: 'type-mismatch',
          message: `expected an array but received ${formatDiagnosticValue(
            value
          )}`,
          expected: 'array',
          actual: value,
        });
        return false;
      }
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

        if (value.length < startPatterns.length + endPatterns.length) {
          context.record({
            reason: 'array-length',
            message: `expected at least ${
              startPatterns.length + endPatterns.length
            } array elements but received ${value.length}`,
            expected: startPatterns.length + endPatterns.length,
            actual: value.length,
          });
          return false;
        }

        const startValues = value.slice(0, startPatterns.length);
        const endValues =
          endPatterns.length === 0 ? [] : value.slice(-endPatterns.length);
        const middleValues = value.slice(
          startPatterns.length,
          endPatterns.length === 0 ? Infinity : -endPatterns.length
        );

        return (
          startPatterns.every((subPattern, i) =>
            matchPattern(subPattern, startValues[i], select, context.child(i))
          ) &&
          endPatterns.every((subPattern, i) =>
            matchPattern(
              subPattern,
              endValues[i],
              select,
              context.child(value.length - endPatterns.length + i)
            )
          ) &&
          (variadicPatterns.length === 0
            ? true
            : matchPattern(
                variadicPatterns[0],
                middleValues,
                select,
                context.child(startPatterns.length)
              ))
        );
      }

      if (pattern.length !== value.length) {
        context.record({
          reason: 'array-length',
          message: `expected array length ${pattern.length} but received ${value.length}`,
          expected: pattern.length,
          actual: value.length,
        });
        return false;
      }

      return pattern.every((subPattern, i) =>
        matchPattern(subPattern, value[i], select, context.child(i))
      );
    }

    return Reflect.ownKeys(pattern).every((k): boolean => {
      const subPattern = pattern[k];
      const keyContext = context.child(k);
      const ownKey = hasOwnKey(value, k);
      const optionalPattern = isOptionalPattern(subPattern);

      if (!ownKey && !optionalPattern) {
        keyContext.record({
          reason: 'missing-own-key',
          message: `missing own key ${formatDiagnosticValue(
            String(k)
          )}; keys inherited from the prototype chain are not matched`,
          expected: describePattern(subPattern),
          actual: undefined,
        });
        return false;
      }

      const propertyValue = ownKey ? value[k] : undefined;
      return matchPattern(subPattern, propertyValue, select, keyContext);
    });
  }

  if (!Object.is(value, pattern)) {
    context.record({
      reason: 'value-mismatch',
      message: `expected ${describePattern(
        pattern
      )} but received ${formatDiagnosticValue(value)}`,
      expected: pattern,
      actual: value,
    });
    return false;
  }

  return true;
}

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
