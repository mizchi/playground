// The reference front end: source to MIR in four steps, each in a file of its own.
//
//   syntax (spec/syntax.ts) -> names (Names.ts) -> typed tree (Typing.ts) -> MIR (Elaboration.ts)
//
// Then it checks its own MIR with spec/wellformed.ts, so that a bug here is an
// internal error and not wrong code.

import type { Limits } from '../spec/limits.ts';
import { DEFAULT_LIMITS, LimitReached } from '../spec/limits.ts';
import type { Mir } from '../spec/mir.ts';
import { ParseError, parse } from '../spec/syntax.ts';
import type { WellFormed } from '../spec/wellformed.ts';
import { check } from '../spec/wellformed.ts';
import { elaborate } from './Elaboration.ts';
import type { Failure, Verdict } from './Failures.ts';
import { Refusal, internalError, invalid, noFuel } from './Failures.ts';
import { resolve } from './Names.ts';
import { typeProgram } from './Typing.ts';

export function reference(source: string, limits: Limits = DEFAULT_LIMITS): Verdict<WellFormed> {
  try {
    return { kind: 'accepted', value: translate(source, limits) };
  } catch (e) {
    return { kind: 'refused', failure: failureOf(e) };
  }
}

function translate(source: string, limits: Limits): WellFormed {
  let program;
  try {
    program = parse(source, limits);
  } catch (e) {
    if (e instanceof ParseError) throw invalid(e.finding);
    if (e instanceof LimitReached) throw noFuel(e.limit);
    throw e;
  }
  const typed = typeProgram(resolve(program), limits);
  const mir: Mir = { fns: {} };
  for (const f of typed) mir.fns[f.name] = elaborate(f);
  const checked = check(mir);
  if (!checked.ok) throw internalError(`the MIR is ill formed: ${checked.problems.join('; ')}`);
  return checked.mir;
}

function failureOf(e: unknown): Failure {
  if (e instanceof Refusal) return e.failure;
  return { kind: 'internal_error', reason: e instanceof Error ? e.message : String(e) };
}

export { show } from './Failures.ts';
