import {
  BranchTrace,
  MatchTrace,
  formatMatchTrace,
} from './internals/diagnostics';

/**
 * Error when the given input value does not match any included pattern
 * and .exhaustive() was specified
 */

export class NonExhaustiveError extends Error {
  readonly attempts: BranchTrace[];
  readonly trace?: MatchTrace;

  constructor(public input: unknown, trace?: MatchTrace) {
    let displayedValue;
    try {
      displayedValue = JSON.stringify(input);
    } catch (e) {
      try {
        displayedValue = String(input);
      } catch (e) {
        displayedValue = '<unserializable>';
      }
    }
    super(`Pattern matching error: no pattern matches value ${displayedValue}`);
    this.name = 'NonExhaustiveError';
    this.trace = trace;
    this.attempts = trace?.branches ?? [];
  }

  get diagnosticReport(): string {
    return formatMatchTrace(this.attempts);
  }

  get details(): string {
    return this.diagnosticReport;
  }

  toString(): string {
    const report = this.diagnosticReport;
    return report
      ? `${this.name}: ${this.message}\n${report}`
      : super.toString();
  }
}
