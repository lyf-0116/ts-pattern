import { Pattern } from './types/Pattern';
import { Match } from './types/Match';
import * as symbols from './internals/symbols';
import { matchPattern } from './internals/helpers';
import { NonExhaustiveError } from './errors';
import { createDiagnosticCollector, MatchTrace } from './internals/diagnostics';
import type { BranchTrace, MatchMismatch } from './internals/diagnostics';

type MatchState<output> =
  | { matched: true; value: output }
  | { matched: false; value: undefined };

const unmatched: MatchState<never> = {
  matched: false,
  value: undefined,
};

/**
 * `match` creates a **pattern matching expression**.
 *  * Use `.with(pattern, handler)` to pattern match on the input.
 *  * Use `.exhaustive()` or `.otherwise(() => defaultValue)` to end the expression and get the result.
 *
 * [Read the documentation for `match` on GitHub](https://github.com/gvergnaud/ts-pattern#match)
 *
 * @example
 *  declare let input: "A" | "B";
 *
 *  return match(input)
 *    .with("A", () => "It's an A!")
 *    .with("B", () => "It's a B!")
 *    .exhaustive();
 *
 */
export function match<const input, output = symbols.unset>(
  value: input
): Match<input, output> {
  return new MatchExpression(value, unmatched) as any;
}

/**
 * This class represents a match expression. It follows the
 * builder pattern, we chain methods to add features to the expression
 * until we call `.exhaustive`, `.otherwise` or the unsafe `.run`
 * method to execute it.
 *
 * The types of this class aren't public, the public type definition
 * can be found in src/types/Match.ts.
 */
class MatchExpression<input, output> {
  constructor(
    private input: input,
    private state: MatchState<output>,
    private trace: MatchTrace = new MatchTrace()
  ) {}

  with(...args: any[]): MatchExpression<input, output> {
    if (this.state.matched) return this;

    const handler: (selection: unknown, value: input) => output =
      args[args.length - 1];

    const patterns: Pattern<input>[] = [args[0]];
    let predicate: ((value: input) => unknown) | undefined = undefined;

    if (args.length === 3 && typeof args[1] === 'function') {
      // case with guard as second argument
      predicate = args[1];
    } else if (args.length > 2) {
      // case with several patterns
      patterns.push(...args.slice(1, args.length - 1));
    }

    let hasSelections = false;
    let selected: Record<string, unknown> = {};
    const select = (key: string, value: unknown) => {
      hasSelections = true;
      selected[key] = value;
    };

    const branchTrace: BranchTrace = {
      index: this.trace.branches.length,
      kind: 'with',
      patterns,
      patternAttempts: [],
      matched: false,
    };
    const trace = new MatchTrace([...this.trace.branches, branchTrace]);

    let patternMatched = false;
    for (let patternIndex = 0; patternIndex < patterns.length; patternIndex++) {
      const pattern = patterns[patternIndex];
      const mismatches: MatchMismatch[] = [];
      const attempt = {
        index: patternIndex,
        pattern,
        matched: false,
        mismatches,
      };
      branchTrace.patternAttempts.push(attempt);

      const diagnostic = createDiagnosticCollector(mismatches);
      const candidateMatched = matchPattern(
        pattern,
        this.input,
        select,
        diagnostic
      );
      attempt.matched = candidateMatched;

      if (candidateMatched) {
        patternMatched = true;
        break;
      }
    }

    let guardPassed = true;
    if (patternMatched && predicate) {
      guardPassed = Boolean(predicate(this.input));
      branchTrace.guard = { called: true, passed: guardPassed };
    }

    const matched = patternMatched && guardPassed;
    branchTrace.matched = matched;
    branchTrace.rejectedBy = !patternMatched
      ? 'pattern'
      : predicate && !guardPassed
      ? 'guard'
      : undefined;

    const selections = hasSelections
      ? symbols.anonymousSelectKey in selected
        ? selected[symbols.anonymousSelectKey]
        : selected
      : this.input;

    const state = matched
      ? {
          matched: true as const,
          value: handler(selections, this.input),
        }
      : unmatched;

    return new MatchExpression(this.input, state, trace);
  }

  when(
    predicate: (value: input) => unknown,
    handler: (selection: input, value: input) => output
  ): MatchExpression<input, output> {
    if (this.state.matched) return this;

    const matched = Boolean(predicate(this.input));
    const branchTrace: BranchTrace = {
      index: this.trace.branches.length,
      kind: 'when',
      patterns: [],
      patternAttempts: [],
      matched,
      rejectedBy: matched ? undefined : 'predicate',
      guard: { called: true, passed: matched },
    };
    const trace = new MatchTrace([...this.trace.branches, branchTrace]);

    return new MatchExpression<input, output>(
      this.input,
      matched
        ? { matched: true, value: handler(this.input, this.input) }
        : unmatched,
      trace
    );
  }

  otherwise(handler: (value: input) => output): output {
    if (this.state.matched) return this.state.value;
    return handler(this.input);
  }

  exhaustive(unexpectedValueHandler = defaultCatcher): output {
    if (this.state.matched) return this.state.value;
    return unexpectedValueHandler(this.input, this.trace);
  }

  run(): output {
    return this.exhaustive();
  }

  returnType() {
    return this;
  }

  narrow() {
    return this;
  }
}

function defaultCatcher(input: unknown, trace?: MatchTrace): never {
  throw new NonExhaustiveError(input, trace);
}
