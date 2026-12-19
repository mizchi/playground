// The reference front end: source to MIR in four steps, each in a file of its own.
//
//   syntax (spec/syntax.ts) -> names (Names.ts) -> typed tree (Typing.ts) -> MIR (Elaboration.ts)
//
// Then it checks its own MIR with spec/wellformed.ts, so that a bug here is an
// internal error and not wrong code.

import type { Mir } from '../spec/mir.ts';
import { ParseError, parse } from '../spec/syntax.ts';
import { problems } from '../spec/wellformed.ts';
import { elaborate } from './Elaboration.ts';
import type { Failure, Verdict } from './Failures.ts';
import { Refusal, internalError, invalid } from './Failures.ts';
import { resolve } from './Names.ts';
import { typeProgram } from './Typing.ts';

export function reference(source: string): Verdict<Mir> {
  try {
    return { kind: 'accepted', value: translate(source) };
  } catch (e) {
    return { kind: 'refused', failure: failureOf(e) };
  }
}

function translate(source: string): Mir {
  let program;
  try {
    program = parse(source);
  } catch (e) {
    if (e instanceof ParseError) throw invalid(e.reason, e.pos);
    throw e;
  }
  const typed = typeProgram(resolve(program));
  const mir: Mir = { fns: {} };
  for (const f of typed) mir.fns[f.name] = elaborate(f);
  const found = problems(mir);
  if (found.length > 0) throw internalError(`the MIR is ill formed: ${found.join('; ')}`);
  return mir;
}

function failureOf(e: unknown): Failure {
  if (e instanceof Refusal) return e.failure;
  // JavaScript's own stack overflow is the reference's recursion, too.
  if (e instanceof RangeError && /call stack/.test(e.message)) return { kind: 'no_fuel' };
  return { kind: 'internal_error', reason: e instanceof Error ? e.message : String(e) };
}

export { show } from './Failures.ts';
