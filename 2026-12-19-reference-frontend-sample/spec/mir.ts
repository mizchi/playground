// MIR: what both front ends produce, and what spec/semantics.ts runs.
// The two front ends needn't produce the same text, only MIR that behaves the same.

export type Ty = 'int' | 'bool';
export type Value = number | boolean;

export type Operand =
  | { kind: 'local'; local: number }
  | { kind: 'const'; value: Value };

// `a > b` has no operator of its own: a front end writes it as `lt(b, a)`.
export type BinOp = 'add' | 'sub' | 'mul' | 'div' | 'rem' | 'eq' | 'ne' | 'lt' | 'le';

export type Rvalue =
  | { kind: 'use'; op: Operand }
  | { kind: 'neg'; op: Operand }
  | { kind: 'not'; op: Operand }
  | { kind: 'binary'; op: BinOp; left: Operand; right: Operand }
  | { kind: 'call'; fn: string; args: Operand[] };

export type Statement =
  | { kind: 'assign'; dst: number; value: Rvalue }
  | { kind: 'print'; op: Operand };

export type Terminator =
  | { kind: 'goto'; target: number }
  | { kind: 'branch'; cond: Operand; then: number; else: number }
  | { kind: 'return'; op: Operand }
  | { kind: 'unreachable' }; // reaching it is undefined

export type BasicBlock = { statements: Statement[]; terminator: Terminator };

// The first `params.length` locals are the parameters. Block 0 is the entry.
export type Body = { params: Ty[]; result: Ty; locals: Ty[]; blocks: BasicBlock[] };
export type Mir = { fns: Record<string, Body> };

export const local = (n: number): Operand => ({ kind: 'local', local: n });
export const constant = (value: Value): Operand => ({ kind: 'const', value });

export function showOperand(op: Operand): string {
  return op.kind === 'local' ? `_${op.local}` : String(op.value);
}

function showRvalue(r: Rvalue): string {
  switch (r.kind) {
    case 'use': return showOperand(r.op);
    case 'neg': return `neg(${showOperand(r.op)})`;
    case 'not': return `not(${showOperand(r.op)})`;
    case 'binary': return `${r.op}(${showOperand(r.left)}, ${showOperand(r.right)})`;
    case 'call': return `${r.fn}(${r.args.map(showOperand).join(', ')})`;
  }
}

function showTerminator(t: Terminator): string {
  switch (t.kind) {
    case 'goto': return `goto bb${t.target}`;
    case 'branch': return `branch ${showOperand(t.cond)} -> bb${t.then}, bb${t.else}`;
    case 'return': return `return ${showOperand(t.op)}`;
    case 'unreachable': return 'unreachable';
  }
}

export function show(mir: Mir): string {
  const out: string[] = [];
  for (const [name, body] of Object.entries(mir.fns)) {
    const params = body.params.map((t, i) => `_${i}: ${t}`).join(', ');
    out.push(`fn ${name}(${params}) -> ${body.result} {`);
    out.push(`  locals: ${body.locals.map((t, i) => `_${i}: ${t}`).join(', ')}`);
    body.blocks.forEach((b, i) => {
      out.push(`  bb${i}:`);
      for (const s of b.statements) {
        out.push(s.kind === 'assign' ? `    _${s.dst} = ${showRvalue(s.value)}` : `    print ${showOperand(s.op)}`);
      }
      out.push(`    ${showTerminator(b.terminator)}`);
    });
    out.push('}');
  }
  return out.join('\n');
}
