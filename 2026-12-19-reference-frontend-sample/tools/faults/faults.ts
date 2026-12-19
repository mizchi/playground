// The faults that tools/faults/run.ts plants, one at a time, in a copy of the repository.
// Each edit's text has to be in its file exactly once, or the fault isn't planted.

export type Fault = { name: string; why: string; edits: { file: string; find: string; put: string }[] };

export const FAULTS: Fault[] = [
  {
    name: 'reference-swaps-and-or',
    why: 'the reference lowers `&&` as `||`',
    edits: [{ file: 'reference/Elaboration.ts', find: "jump(e.op === '&&' ?", put: "jump(e.op === '||' ?" }],
  },
  {
    name: 'reference-let-sees-itself',
    why: "a let's name is in scope in its own value",
    edits: [{
      file: 'reference/Names.ts',
      find: "        const init = expr(scopes, s.init);\n        return { kind: 'let', variable: declare(scopes[scopes.length - 1], s.name), type: s.type, init, pos: s.pos };",
      put: "        const variable = declare(scopes[scopes.length - 1], s.name);\n        return { kind: 'let', variable, type: s.type, init: expr(scopes, s.init), pos: s.pos };",
    }],
  },
  {
    name: 'compiler-greater-unswapped',
    why: 'the compiler lowers `a > b` as `a < b`',
    edits: [{ file: 'compiler/compile.ts', find: "left = b.op; right = a.op; type = 'bool';", put: "type = 'bool';" }],
  },
  {
    name: 'compiler-limit-hides-function',
    why: 'a function that meets a limit is dropped, so a call of it is refused as a call of nothing',
    edits: [{ file: 'compiler/compile.ts', find: '      met ??= e;', put: '      met ??= e;\n      signatures.delete(f.name);' }],
  },
  {
    name: 'fold-keeps-stale-constant',
    why: 'fold forgets to drop what it knew of a local that is written again',
    edits: [{ file: 'compiler/optimize.ts', find: '      known.delete(s.dst);\n', put: '' }],
  },
  {
    name: 'allocate-ignores-loops',
    why: 'the untrusted search forgets that a loop runs a range again',
    edits: [{ file: 'compiler/allocate.ts', find: '        if (s > i) continue;', put: '        continue;' }],
  },
  {
    name: 'check-slots-accepts-all',
    why: 'the trusted check of the slots accepts anything',
    edits: [{ file: 'spec/check_slots.ts', find: 'export function checkSlots(body: Body, slot: number[]): string[] {', put: 'export function checkSlots(body: Body, slot: number[]): string[] {\n  return [];' }],
  },
  {
    name: 'allocate-ignores-loops+check-slots-accepts-all',
    why: 'both at once: a wrong search, and a check that lets it through',
    edits: [
      { file: 'compiler/allocate.ts', find: '        if (s > i) continue;', put: '        continue;' },
      { file: 'spec/check_slots.ts', find: 'export function checkSlots(body: Body, slot: number[]): string[] {', put: 'export function checkSlots(body: Body, slot: number[]): string[] {\n  return [];' },
    ],
  },
];
