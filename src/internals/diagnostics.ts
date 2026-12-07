/**
 * Flat diagnostics collected while evaluating one pattern candidate.
 *
 * The path is stored as an array of property segments. Recursive evaluation
 * shares the same mismatch list and appends one segment to a copied path, so
 * nested failures never become arrays of arrays.
 *
 * @module
 * @private
 * @internal
 */

export type DiagnosticPathSegment = PropertyKey;

export type MatchMismatchReason =
  | 'missing-own-key'
  | 'value-mismatch'
  | 'type-mismatch'
  | 'array-length'
  | 'matcher-mismatch'
  | 'guard-rejected'
  | 'predicate-rejected';

export interface MatchMismatch {
  path: DiagnosticPathSegment[];
  reason: MatchMismatchReason;
  message: string;
  expected?: unknown;
  actual?: unknown;
}

export interface DiagnosticCollector {
  readonly path: DiagnosticPathSegment[];
  record(
    mismatch: Omit<MatchMismatch, 'path'> & {
      path?: DiagnosticPathSegment[];
    }
  ): void;
  child(key: DiagnosticPathSegment): DiagnosticCollector;
}

export function createDiagnosticCollector(
  mismatches: MatchMismatch[] = [],
  path: DiagnosticPathSegment[] = []
): DiagnosticCollector {
  return {
    path,
    record(mismatch) {
      mismatches.push({
        ...mismatch,
        path: mismatch.path ?? path,
      });
    },
    child(key) {
      return createDiagnosticCollector(mismatches, [...path, key]);
    },
  };
}

export function formatDiagnosticValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'symbol') return value.toString();
  if (typeof value === 'function') {
    return `[Function${value.name ? ` ${value.name}` : ''}]`;
  }
  if (value === undefined) return 'undefined';
  if (typeof value === 'bigint') return `${value.toString()}n`;
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value, (_key, nestedValue) => {
        if (typeof nestedValue === 'bigint')
          return `${nestedValue.toString()}n`;
        if (typeof nestedValue === 'function') {
          return `[Function${nestedValue.name ? ` ${nestedValue.name}` : ''}]`;
        }
        return nestedValue;
      });
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export function formatDiagnosticPath(path: DiagnosticPathSegment[]): string {
  if (path.length === 0) return '<root>';
  return path
    .map((segment) =>
      typeof segment === 'symbol' ? segment.toString() : String(segment)
    )
    .join('.');
}

const matcherSymbol = Symbol.for('@ts-pattern/matcher');

function matcherDescription(pattern: object): string {
  const matcher = (pattern as Record<symbol, unknown>)[matcherSymbol];
  let matcherType = 'matcher';
  try {
    const protocol =
      typeof matcher === 'function'
        ? (matcher as () => { matcherType?: string })()
        : undefined;
    matcherType = protocol?.matcherType ?? 'matcher';
  } catch {
    // Pattern description is best-effort diagnostics only.
  }
  return `P.${matcherType}`;
}

export function describePattern(pattern: unknown, depth = 0): string {
  if (depth > 4) return '[pattern]';

  if (
    pattern !== null &&
    typeof pattern === 'object' &&
    matcherSymbol in pattern
  ) {
    return matcherDescription(pattern);
  }

  if (Array.isArray(pattern)) {
    return `[${pattern
      .map((subPattern) => describePattern(subPattern, depth + 1))
      .join(', ')}]`;
  }

  if (pattern !== null && typeof pattern === 'object') {
    const entries = Reflect.ownKeys(pattern).map((key) => {
      const keyText =
        typeof key === 'symbol' ? key.toString() : JSON.stringify(String(key));
      const value = (pattern as Record<PropertyKey, unknown>)[key];
      return `${keyText}: ${describePattern(value, depth + 1)}`;
    });
    return `{ ${entries.join(', ')} }`;
  }

  return formatDiagnosticValue(pattern);
}

export interface PatternAttemptTrace {
  index: number;
  pattern: unknown;
  matched: boolean;
  mismatches: MatchMismatch[];
}

export interface BranchTrace {
  index: number;
  kind: 'with' | 'when';
  patterns: unknown[];
  patternAttempts: PatternAttemptTrace[];
  matched: boolean;
  rejectedBy?: 'pattern' | 'guard' | 'predicate';
  guard?: {
    called: boolean;
    passed: boolean;
  };
}

export class MatchTrace {
  readonly branches: BranchTrace[];

  constructor(branches: BranchTrace[] = []) {
    this.branches = branches;
  }
}

function branchMismatches(branch: BranchTrace): MatchMismatch[] {
  return branch.patternAttempts.flatMap((attempt) => attempt.mismatches);
}

export function formatBranchTrace(branch: BranchTrace): string {
  const lines: string[] = [];
  const label =
    branch.kind === 'when'
      ? `Branch ${branch.index + 1} (.when)`
      : `Branch ${branch.index + 1} (.with)`;

  if (branch.kind === 'when') {
    lines.push(
      `${label}: ${branch.matched ? 'predicate matched' : 'predicate rejected'}`
    );
    for (const mismatch of branchMismatches(branch)) {
      lines.push(
        `  - ${formatDiagnosticPath(mismatch.path)}: ${mismatch.message}`
      );
    }
    return lines.join('\n');
  }

  const patternList = branch.patterns
    .map((pattern, index) =>
      branch.patterns.length > 1
        ? `pattern ${index + 1}: ${describePattern(pattern)}`
        : describePattern(pattern)
    )
    .join(' ; ');

  lines.push(`${label}: ${patternList}`);

  if (branch.matched) {
    lines.push('  result: branch matched');
  } else if (branch.rejectedBy === 'guard') {
    lines.push('  result: pattern matched, guard rejected');
  } else {
    lines.push('  result: no pattern matched');
  }

  for (const attempt of branch.patternAttempts) {
    if (attempt.matched) {
      if (branch.rejectedBy === 'guard') {
        lines.push(
          `  matched pattern ${attempt.index + 1}; guard did not pass`
        );
      }
      continue;
    }

    if (branch.patternAttempts.length > 1) {
      lines.push(`  pattern ${attempt.index + 1}:`);
    }
    if (attempt.mismatches.length === 0) {
      lines.push('    - pattern did not match');
    }
    for (const mismatch of attempt.mismatches) {
      lines.push(
        `    - ${formatDiagnosticPath(mismatch.path)}: ${mismatch.message}`
      );
    }
  }

  if (branch.guard?.called && !branch.guard.passed) {
    lines.push('  guard: returned a falsy value');
  }

  return lines.join('\n');
}

export function formatMatchTrace(
  trace: readonly BranchTrace[] | MatchTrace
): string {
  const branches = trace instanceof MatchTrace ? trace.branches : trace;
  return branches.map(formatBranchTrace).join('\n');
}
