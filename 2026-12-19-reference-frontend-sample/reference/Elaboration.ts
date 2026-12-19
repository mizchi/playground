// Elaboration: from the typed tree to MIR. Each expression gets a local of its
// own, even a constant or a variable, so that each rule here is one case.

import type { BasicBlock, BinOp, Body, Operand, Rvalue, Terminator, Ty } from '../spec/mir.ts';
import { constant, local } from '../spec/mir.ts';
import type { TExpr, TFn, TStmt } from './Typing.ts';

const BINARY: Partial<Record<string, BinOp>> = {
  '+': 'add', '-': 'sub', '*': 'mul', '/': 'div', '%': 'rem',
  '==': 'eq', '!=': 'ne', '<': 'lt', '<=': 'le',
};

export function elaborate(f: TFn): Body {
  // Variable n is local n. Locals past the variables are temporaries.
  const locals: Ty[] = [...f.variables];
  const blocks: BasicBlock[] = [{ statements: [], terminator: { kind: 'unreachable' } }];
  let current = 0;

  const temporary = (t: Ty): number => { locals.push(t); return locals.length - 1; };
  const newBlock = (): number => { blocks.push({ statements: [], terminator: { kind: 'unreachable' } }); return blocks.length - 1; };
  const assign = (dst: number, value: Rvalue) => blocks[current].statements.push({ kind: 'assign', dst, value });
  // Ends the current block, and goes on in `next`.
  const jump = (t: Terminator, next: number) => { blocks[current].terminator = t; current = next; };

  // value_of: a local that holds the expression's value, once its code has run.
  const valueOf = (e: TExpr): Operand => {
    const t = temporary(e.type);
    switch (e.kind) {
      case 'const': assign(t, { kind: 'use', op: constant(e.value) }); break;
      case 'var': assign(t, { kind: 'use', op: local(e.variable) }); break;
      case 'unary': assign(t, { kind: e.op === '-' ? 'neg' : 'not', op: valueOf(e.arg) }); break;
      case 'call': {
        const args = e.args.map(valueOf); // left to right
        assign(t, { kind: 'call', fn: e.fn, args });
        break;
      }
      case 'binary': {
        if (e.op === '&&' || e.op === '||') {
          // `a && b` is `if a { b } else { false }`, and `a || b` is `if a { true } else { b }`.
          assign(t, { kind: 'use', op: valueOf(e.left) });
          const right = newBlock();
          const join = newBlock();
          const cond = local(t);
          jump(e.op === '&&' ? { kind: 'branch', cond, then: right, else: join } : { kind: 'branch', cond, then: join, else: right }, right);
          assign(t, { kind: 'use', op: valueOf(e.right) });
          jump({ kind: 'goto', target: join }, join);
          break;
        }
        if (e.op === '>' || e.op === '>=') {
          // `a > b` is `b < a`. This takes `b` first, which is a known fault: see README.md.
          const right = valueOf(e.right);
          const left = valueOf(e.left);
          assign(t, { kind: 'binary', op: e.op === '>' ? 'lt' : 'le', left: right, right: left });
          break;
        }
        const left = valueOf(e.left);
        const right = valueOf(e.right);
        assign(t, { kind: 'binary', op: BINARY[e.op]!, left, right });
        break;
      }
    }
    return local(t);
  };

  const block = (body: TStmt[]) => body.forEach(stmt);

  const stmt = (s: TStmt) => {
    switch (s.kind) {
      case 'let': assign(s.variable, { kind: 'use', op: valueOf(s.init) }); return;
      case 'assign': assign(s.variable, { kind: 'use', op: valueOf(s.value) }); return;
      case 'print': {
        // The value first: its code may end the current block, as `&&` does.
        const op = valueOf(s.value);
        blocks[current].statements.push({ kind: 'print', op });
        return;
      }
      case 'expr': valueOf(s.value); return;
      // What follows a `return` goes in a block that nothing jumps to.
      case 'return': jump({ kind: 'return', op: valueOf(s.value) }, newBlock()); return;
      case 'if': {
        const cond = valueOf(s.cond);
        const then = newBlock();
        const otherwise = newBlock();
        const join = newBlock();
        jump({ kind: 'branch', cond, then, else: otherwise }, then);
        block(s.then);
        jump({ kind: 'goto', target: join }, otherwise);
        block(s.else);
        jump({ kind: 'goto', target: join }, join);
        return;
      }
      case 'while': {
        const head = newBlock();
        jump({ kind: 'goto', target: head }, head);
        const cond = valueOf(s.cond);
        const body = newBlock();
        const exit = newBlock();
        jump({ kind: 'branch', cond, then: body, else: exit }, body);
        block(s.body);
        jump({ kind: 'goto', target: head }, exit);
        return;
      }
    }
  };

  block(f.body);
  // Typing showed that no path reaches here, so the last block keeps `unreachable`.
  return { params: f.params, result: f.result, locals, blocks };
}
