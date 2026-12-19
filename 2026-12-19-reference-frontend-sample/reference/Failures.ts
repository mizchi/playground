// How the reference refuses a program. Only `invalid` is a verdict on it.

import type { Pos } from '../spec/syntax.ts';

export type Failure =
  | { kind: 'invalid'; reason: string; pos?: Pos }
  | { kind: 'undecided'; reason: string; pos?: Pos } // the rule is too subtle to state here
  | { kind: 'no_fuel' } // a recursion went deeper than FUEL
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

export const invalid = (reason: string, pos?: Pos) => new Refusal({ kind: 'invalid', reason, pos });
export const undecided = (reason: string, pos?: Pos) => new Refusal({ kind: 'undecided', reason, pos });
export const noFuel = () => new Refusal({ kind: 'no_fuel' });
export const internalError = (reason: string) => new Refusal({ kind: 'internal_error', reason });

// How deep an expression may nest.
export const FUEL = 64;

// The form the tests' `//=` lines use. An internal error's reason is left out,
// so that a test can't come to expect one.
export function show(f: Failure): string {
  switch (f.kind) {
    case 'invalid': return `invalid: ${f.reason}`;
    case 'undecided': return `undecided: ${f.reason}`;
    case 'no_fuel': return 'no_fuel';
    case 'internal_error': return 'internal_error';
  }
}
