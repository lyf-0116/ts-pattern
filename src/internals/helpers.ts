/**
 * @module
 * @private
 * @internal
 */

import * as symbols from './symbols';
import { SelectionType } from '../types/FindSelected';
import { Pattern, Matcher, MatcherType } from '../types/Pattern';

type Selector = (key: string, value: unknown) => void;

type CompiledPattern =
  | { kind: 'value'; value: any }
  | { kind: 'matcher'; matcher: any }
  | {
      kind: 'object';
      keys: PropertyKey[];
      patterns: CompiledPattern[];
      optional: boolean[];
    }
  | {
      kind: 'tuple';
      length: number;
      patterns: CompiledPattern[];
      endPatterns: CompiledPattern[];
      hasVariadic: boolean;
      variadic?: CompiledPattern;
      requiredEndCount: number;
      optionalEndCount: number;
    };

const compiledPatterns = new WeakMap<object, CompiledPattern>();
const matchers = new WeakMap<object, any>();
const selectionKeys = new WeakMap<object, string[]>();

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

const getMatcher = (pattern: any): any => {
  let matcher = matchers.get(pattern);
  if (matcher === undefined) {
    matcher = pattern[symbols.matcher]();
    matchers.set(pattern, matcher);
  }
  return matcher;
};

const isCacheable = (pattern: unknown): pattern is object =>
  isObject(pattern) || typeof pattern === 'function';

const compilePattern = (pattern: any): CompiledPattern => {
  if (isCacheable(pattern)) {
    const cached = compiledPatterns.get(pattern);
    if (cached) return cached;
  }

  if (isMatcher(pattern)) {
    const compiled: CompiledPattern = {
      kind: 'matcher',
      matcher: getMatcher(pattern),
    };
    if (isCacheable(pattern)) compiledPatterns.set(pattern, compiled);
    return compiled;
  }

  if (!isObject(pattern)) {
    if (typeof pattern === 'function') {
      const compiled: CompiledPattern = { kind: 'value', value: pattern };
      compiledPatterns.set(pattern, compiled);
      return compiled;
    }
    return { kind: 'value', value: pattern };
  }

  if (Array.isArray(pattern)) {
    const startPatterns: CompiledPattern[] = [];
    const endPatterns: CompiledPattern[] = [];
    let variadicPattern: CompiledPattern | undefined;
    let variadicCount = 0;

    const length = pattern.length;
    for (let i = 0; i < length; i++) {
      const subpattern = pattern[i];
      if (isMatcher(subpattern) && subpattern[symbols.isVariadic]) {
        variadicCount++;
        variadicPattern = compilePattern(subpattern);
      } else if (variadicPattern) {
        endPatterns.push(compilePattern(subpattern));
      } else {
        startPatterns.push(compilePattern(subpattern));
      }
    }

    if (variadicCount > 1) {
      throw new Error(
        `Pattern error: Using \`...P.array(...)\` several times in a single pattern is not allowed.`
      );
    }

    const optionalPatterns = variadicPattern ? endPatterns : startPatterns;
    let optionalEndCount = 0;
    for (let i = optionalPatterns.length - 1; i >= 0; i--) {
      const subpattern = optionalPatterns[i];
      if (
        subpattern.kind === 'matcher' &&
        subpattern.matcher.matcherType === 'optional'
      ) {
        optionalEndCount++;
      } else {
        break;
      }
    }

    const compiled: CompiledPattern = variadicPattern
      ? {
          kind: 'tuple',
          length,
          patterns: startPatterns,
          endPatterns,
          hasVariadic: true,
          variadic: variadicPattern,
          requiredEndCount: endPatterns.length - optionalEndCount,
          optionalEndCount,
        }
      : {
          kind: 'tuple',
          length,
          patterns: startPatterns,
          endPatterns,
          hasVariadic: false,
          requiredEndCount: 0,
          optionalEndCount,
        };

    compiledPatterns.set(pattern, compiled);
    return compiled;
  }

  const keys = Reflect.ownKeys(pattern);
  const patterns = new Array<CompiledPattern>(keys.length);
  const optional = new Array<boolean>(keys.length);
  for (let i = 0; i < keys.length; i++) {
    const subpattern = compilePattern(pattern[keys[i]]);
    patterns[i] = subpattern;
    optional[i] =
      subpattern.kind === 'matcher' &&
      subpattern.matcher.matcherType === 'optional';
  }

  const compiled: CompiledPattern = {
    kind: 'object',
    keys,
    patterns,
    optional,
  };
  compiledPatterns.set(pattern, compiled);
  return compiled;
};

const matchVariadicTuple = (
  pattern: Extract<CompiledPattern, { kind: 'tuple' }>,
  value: any[],
  select: Selector
): boolean => {
  const endPatterns = pattern.endPatterns;
  const requiredEndCount = pattern.requiredEndCount;
  const optionalEndCount = pattern.optionalEndCount;
  const startCount = pattern.patterns.length;
  const valueLength = value.length;
  const variadicPattern = pattern.variadic!;

  for (
    let presentOptionalEnds = optionalEndCount;
    presentOptionalEnds >= 0;
    presentOptionalEnds--
  ) {
    const endConsumed = requiredEndCount + presentOptionalEnds;
    if (valueLength < startCount + endConsumed) continue;

    let collected: Record<string, unknown> | undefined;
    const collect = (key: string, selectedValue: unknown) => {
      if (collected === undefined) collected = {};
      collected[key] = selectedValue;
    };

    let matched = true;
    for (let i = 0; i < startCount; i++) {
      if (!matchCompiled(pattern.patterns[i], value[i], collect)) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;

    const endStart = valueLength - endConsumed;
    for (let i = 0; i < requiredEndCount; i++) {
      if (!matchCompiled(endPatterns[i], value[endStart + i], collect)) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;

    for (let i = 0; i < presentOptionalEnds; i++) {
      if (
        !matchCompiled(
          endPatterns[requiredEndCount + i],
          value[endStart + requiredEndCount + i],
          collect
        )
      ) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;

    for (
      let i = requiredEndCount + presentOptionalEnds;
      i < endPatterns.length;
      i++
    ) {
      if (!matchCompiled(endPatterns[i], undefined, collect)) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;

    const middleValues = value.slice(startCount, endStart);
    if (!matchCompiled(variadicPattern, middleValues, collect)) {
      continue;
    }

    if (collected !== undefined) {
      const keys = Object.keys(collected);
      for (let i = 0; i < keys.length; i++) select(keys[i], collected[keys[i]]);
    }
    return true;
  }

  return false;
};

const matchCompiled = (
  pattern: CompiledPattern,
  value: any,
  select: Selector
): boolean => {
  switch (pattern.kind) {
    case 'value':
      return Object.is(value, pattern.value);
    case 'matcher': {
      const matcher = pattern.matcher;
      const result = matcher.match(
        matcher.matcherType === 'optional' && value === null ? undefined : value
      );
      if (result.matched && result.selections) {
        const keys = Object.keys(result.selections);
        for (let i = 0; i < keys.length; i++) {
          select(keys[i], result.selections[keys[i]]);
        }
      }
      return result.matched;
    }
    case 'object': {
      if (!isObject(value)) return false;
      const keys = pattern.keys;
      if (Array.isArray(value)) {
        let hasMatchingKey = false;
        for (let i = 0; i < keys.length; i++) {
          if (keys[i] in value) {
            hasMatchingKey = true;
            break;
          }
        }
        if (!hasMatchingKey) return false;
      }
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (!(key in value) && !pattern.optional[i]) return false;
        if (!matchCompiled(pattern.patterns[i], value[key], select)) {
          return false;
        }
      }
      return true;
    }
    case 'tuple': {
      if (!Array.isArray(value)) return false;
      if (pattern.hasVariadic) {
        return matchVariadicTuple(pattern, value, select);
      }
      const valueLength = value.length;
      const requiredLength = pattern.length - pattern.optionalEndCount;
      if (valueLength > pattern.length || valueLength < requiredLength) {
        return false;
      }
      for (let i = 0; i < valueLength; i++) {
        if (!matchCompiled(pattern.patterns[i], value[i], select)) {
          return false;
        }
      }
      for (let i = valueLength; i < pattern.length; i++) {
        if (!matchCompiled(pattern.patterns[i], undefined, select)) {
          return false;
        }
      }
      return true;
    }
  }
};

// tells us if the value matches a given pattern.
// @internal
export const matchPattern = (
  pattern: any,
  value: any,
  select: (key: string, value: unknown) => void
): boolean => matchCompiled(compilePattern(pattern), value, select);

// @internal
export const getSelectionKeys = (pattern: any): string[] => {
  const cacheable = isCacheable(pattern);
  if (cacheable) {
    const cached = selectionKeys.get(pattern);
    if (cached) return cached;
  }

  let keys: string[] = [];
  if (isObject(pattern)) {
    if (isMatcher(pattern)) {
      keys = getMatcher(pattern).getSelectionKeys?.() ?? [];
    } else if (Array.isArray(pattern)) {
      keys = flatMap(pattern, getSelectionKeys);
    } else {
      keys = flatMap(Reflect.ownKeys(pattern), (key) =>
        getSelectionKeys(pattern[key])
      );
    }
  }

  if (cacheable) selectionKeys.set(pattern, keys);
  return keys;
};

// @internal
export const flatMap = <a, b>(
  xs: readonly a[],
  f: (v: a) => readonly b[]
): b[] => xs.reduce<b[]>((acc, x) => acc.concat(f(x)), []);
