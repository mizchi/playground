// How the reference refuses a program. Only `invalid` is a verdict on it.

import type { Finding } from '../spec/findings.ts';
import type { Limits } from '../spec/limits.ts';
import type { Pos } from '../spec/syntax.ts';

export type Failure =
  | { kind: 'invalid'; finding: Finding } // the one verdict: the program is wrong
  | { kind: 'undecided'; reason: string; pos?: Pos } // the rule is too subtle to state here
  | { kind: 'no_fuel'; limit: keyof Limits } // a recursion went deeper than a limit allows
  | { kind: 'internal_error'; reason: string }; // a bug in the reference

export type Verdict<A> = { kind: 'accepted'; value: A } | { kind: 'refused'; failure: Failure };

// The reference throws a Refusal and catches it once, in index.ts.
// That reads like Rust's `?`: any step may stop the whole translation.
export class Refusal extends Error {
  failure: Failure;
  constructor(failure: Failure) {
    super(show(failure));
    this.failure = failure;
  }
}

export const invalid = (finding: Finding) => new Refusal({ kind: 'invalid', finding });
export const undecided = (reason: string, pos?: Pos) => new Refusal({ kind: 'undecided', reason, pos });
export const noFuel = (limit: keyof Limits) => new Refusal({ kind: 'no_fuel', limit });
export const internalError = (reason: string) => new Refusal({ kind: 'internal_error', reason });

// The form the tests' `//=` lines use: a finding by its code, which is never
// renamed. An internal error's reason is left out, so that no test can expect one.
export function show(f: Failure): string {
  switch (f.kind) {
    case 'invalid': return `invalid: ${f.finding.code}`;
    case 'undecided': return `undecided: ${f.reason}`;
    case 'no_fuel': return `no_fuel: ${f.limit}`;
    case 'internal_error': return 'internal_error';
  }
}
