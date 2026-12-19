// The two front ends, and the optimizer, as the tests see them: each result is
// one line of text, in the form that the cases' comment lines use.

import { compile } from '../compiler/compile.ts';
import { optimize } from '../compiler/optimize.ts';
import { reference, show } from '../reference/index.ts';
import type { Limits } from '../spec/limits.ts';
import { DEFAULT_LIMITS } from '../spec/limits.ts';
import { render, run } from '../spec/semantics.ts';
import type { WellFormed } from '../spec/wellformed.ts';
import { check } from '../spec/wellformed.ts';

export type Result = { text: string; mir?: WellFormed };

// `valid`, `invalid: CODE`, `limit: LIMIT`, or `internal_error` if its MIR is ill formed.
export function byCompiler(source: string, limits: Limits = DEFAULT_LIMITS): Result {
  const c = compile(source, limits);
  if (c.kind === 'refused') return { text: `invalid: ${c.finding.code}` };
  if (c.kind === 'limit') return { text: `limit: ${c.limit}` };
  const checked = check(c.mir);
  return checked.ok ? { text: 'valid', mir: checked.mir } : { text: `internal_error: ${checked.problems[0]}` };
}

// `valid`, `invalid: CODE`, `undecided: REASON`, `no_fuel: LIMIT` or `internal_error`.
export function byReference(source: string, limits: Limits = DEFAULT_LIMITS): Result {
  const r = reference(source, limits);
  return r.kind === 'accepted' ? { text: 'valid', mir: r.value } : { text: show(r.failure) };
}

export function optimized(mir: WellFormed, fuel?: number, notes: string[] = []): Result {
  const checked = check(optimize(mir, fuel, notes));
  return checked.ok ? { text: 'valid', mir: checked.mir } : { text: `internal_error: ${checked.problems[0]}` };
}

export const normal = (s: string) => s.replace(/\s+/g, ' ').trim();
export const outcome = (mir: WellFormed) => normal(render(run(mir)));
