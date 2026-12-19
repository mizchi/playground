// The compiler's front end: one pass from the tree to MIR, which resolves,
// types, folds constants and checks reachability as it goes. It's written to
// be quick and to give the strictest errors, not to be read; reference/ is
// the one to read.

import type { BinOp, BasicBlock, Body, Mir, Operand, Rvalue, Terminator, Ty, Value } from '../spec/mir.ts';
import { constant, local } from '../spec/mir.ts';
import { binary as evaluateBinary } from '../spec/semantics.ts';
import type { Expr, FnDecl, Pos, Program, Stmt, Type } from '../spec/syntax.ts';
import { ParseError, parse } from '../spec/syntax.ts';

export class CompileError extends Error {
  reason: string;
  pos: Pos | undefined;
  constructor(reason: string, pos?: Pos) {
    super(pos ? `${pos.line}:${pos.col}: ${reason}` : reason);
    this.reason = reason;
    this.pos = pos;
  }
}

type Signature = { params: Type[]; result: Type };
type Typed = { op: Operand; type: Ty };

const ARITHMETIC: Record<string, BinOp> = { '+': 'add', '-': 'sub', '*': 'mul', '/': 'div', '%': 'rem' };

export function compile(source: string): Mir {
  let program: Program;
  try {
    program = parse(source);
  } catch (e) {
    if (e instanceof ParseError) throw new CompileError(e.reason, e.pos);
    throw e;
  }
  const signatures = new Map<string, Signature>();
  for (const f of program.fns) {
    if (signatures.has(f.name)) throw new CompileError('a function is defined twice', f.pos);
    signatures.set(f.name, { params: f.params.map((p) => p.type), result: f.result });
  }
  const main = signatures.get('main');
  if (!main) throw new CompileError('there is no main');
  if (main.params.length !== 0 || main.result !== 'int') throw new CompileError('main takes nothing and returns int');
  const fns: Record<string, Body> = {};
  for (const f of program.fns) fns[f.name] = compileFn(f, signatures);
  return { fns };
}

function compileFn(f: FnDecl, signatures: Map<string, Signature>): Body {
  const locals: Ty[] = [];
  const blocks: BasicBlock[] = [];
  const scopes: Map<string, { local: number; type: Ty }>[] = [new Map()];
  let current = 0;
  let reachable = true;

  const newBlock = () => { blocks.push({ statements: [], terminator: { kind: 'unreachable' } }); return blocks.length - 1; };
  const newLocal = (t: Ty) => { locals.push(t); return locals.length - 1; };
  const emit = (dst: number, value: Rvalue) => blocks[current].statements.push({ kind: 'assign', dst, value });
  const finish = (t: Terminator, next: number) => { blocks[current].terminator = t; current = next; };
  const lookUp = (name: string, pos: Pos) => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const found = scopes[i].get(name);
      if (found) return found;
    }
    throw new CompileError(`unknown variable ${name}`, pos);
  };

  for (const p of f.params) {
    if (scopes[0].has(p.name)) throw new CompileError('a parameter is named twice', p.pos);
    scopes[0].set(p.name, { local: newLocal(p.type), type: p.type });
  }
  newBlock();

  const fold = (op: BinOp, a: Value, b: Value, pos: Pos): Value => {
    if ((op === 'div' || op === 'rem') && b === 0) throw new CompileError('division by a constant zero', pos);
    try {
      return evaluateBinary(op, a, b);
    } catch {
      throw new CompileError('a constant overflows', pos);
    }
  };

  const expr = (e: Expr): Typed => {
    switch (e.kind) {
      case 'int': return { op: constant(e.value), type: 'int' };
      case 'bool': return { op: constant(e.value), type: 'bool' };
      case 'var': { const v = lookUp(e.name, e.pos); return { op: local(v.local), type: v.type }; }
      case 'unary': {
        const a = expr(e.arg);
        const want: Ty = e.op === '-' ? 'int' : 'bool';
        if (a.type !== want) throw new CompileError(`\`${e.op}\` takes ${want === 'int' ? 'an int' : 'a bool'}`, e.pos);
        if (a.op.kind === 'const') {
          if (e.op === '!') return { op: constant(!a.op.value), type: 'bool' };
          return { op: constant(fold('sub', 0, a.op.value, e.pos)), type: 'int' };
        }
        const t = newLocal(want);
        emit(t, { kind: e.op === '-' ? 'neg' : 'not', op: a.op });
        return { op: local(t), type: want };
      }
      case 'binary': {
        if (e.op === '&&' || e.op === '||') {
          const a = expr(e.left);
          if (a.type !== 'bool') throw new CompileError(`\`${e.op}\` takes bools`, e.pos);
          const decides = e.op === '||';
          if (a.op.kind === 'const' && a.op.value === decides) {
            // `true || x` and `false && x`: `x` is still typed, but never runs.
            const saved = current;
            current = newBlock();
            const b = expr(e.right);
            current = saved;
            if (b.type !== 'bool') throw new CompileError(`\`${e.op}\` takes bools`, e.pos);
            return { op: constant(decides), type: 'bool' };
          }
          const t = newLocal('bool');
          emit(t, { kind: 'use', op: a.op });
          const right = newBlock();
          const join = newBlock();
          finish(decides ? { kind: 'branch', cond: local(t), then: join, else: right } : { kind: 'branch', cond: local(t), then: right, else: join }, right);
          const b = expr(e.right);
          if (b.type !== 'bool') throw new CompileError(`\`${e.op}\` takes bools`, e.pos);
          emit(t, { kind: 'use', op: b.op });
          finish({ kind: 'goto', target: join }, join);
          return { op: local(t), type: 'bool' };
        }
        const a = expr(e.left);
        const b = expr(e.right);
        let op: BinOp;
        let left = a.op;
        let right = b.op;
        let type: Ty;
        if (e.op === '==' || e.op === '!=') {
          if (a.type !== b.type) throw new CompileError(`\`${e.op}\` compares values of different types`, e.pos);
          op = e.op === '==' ? 'eq' : 'ne';
          type = 'bool';
        } else {
          if (a.type !== 'int' || b.type !== 'int') throw new CompileError(`\`${e.op}\` takes ints`, e.pos);
          if (e.op in ARITHMETIC) { op = ARITHMETIC[e.op]; type = 'int'; }
          else if (e.op === '<' || e.op === '<=') { op = e.op === '<' ? 'lt' : 'le'; type = 'bool'; }
          else { op = e.op === '>' ? 'lt' : 'le'; left = b.op; right = a.op; type = 'bool'; }
        }
        if (left.kind === 'const' && right.kind === 'const') return { op: constant(fold(op, left.value, right.value, e.pos)), type };
        if ((op === 'div' || op === 'rem') && right.kind === 'const' && right.value === 0) {
          throw new CompileError('division by a constant zero', e.pos);
        }
        const t = newLocal(type);
        emit(t, { kind: 'binary', op, left, right });
        return { op: local(t), type };
      }
      case 'call': {
        const s = signatures.get(e.callee);
        if (!s) throw new CompileError(`unknown function ${e.callee}`, e.pos);
        if (s.params.length !== e.args.length) throw new CompileError('a call has the wrong number of arguments', e.pos);
        const args = e.args.map((a, i) => {
          const v = expr(a);
          if (v.type !== s.params[i]) throw new CompileError('an argument has the wrong type', a.pos);
          return v.op;
        });
        const t = newLocal(s.result);
        emit(t, { kind: 'call', fn: e.callee, args });
        return { op: local(t), type: s.result };
      }
    }
  };

  const condition = (e: Expr): Operand => {
    const c = expr(e);
    if (c.type !== 'bool') throw new CompileError('a condition is not a bool', e.pos);
    return c.op;
  };

  const block = (body: Stmt[]) => {
    scopes.push(new Map());
    for (const s of body) stmt(s);
    scopes.pop();
  };

  const stmt = (s: Stmt) => {
    if (!reachable) throw new CompileError('a statement is unreachable', s.pos);
    switch (s.kind) {
      case 'let': {
        const v = expr(s.init);
        if (s.type && s.type !== v.type) throw new CompileError("a let's type differs from its value's", s.pos);
        const l = newLocal(v.type);
        emit(l, { kind: 'use', op: v.op });
        scopes[scopes.length - 1].set(s.name, { local: l, type: v.type });
        return;
      }
      case 'assign': {
        const target = lookUp(s.name, s.pos);
        const v = expr(s.value);
        if (v.type !== target.type) throw new CompileError('an assignment changes a type', s.pos);
        emit(target.local, { kind: 'use', op: v.op });
        return;
      }
      case 'print': { const op = expr(s.value).op; blocks[current].statements.push({ kind: 'print', op }); return; }
      case 'expr': expr(s.value); return;
      case 'return': {
        const v = expr(s.value);
        if (v.type !== f.result) throw new CompileError("a return's value has the wrong type", s.pos);
        finish({ kind: 'return', op: v.op }, newBlock());
        reachable = false;
        return;
      }
      case 'if': {
        const cond = condition(s.cond);
        const then = newBlock();
        const otherwise = newBlock();
        const join = newBlock();
        finish({ kind: 'branch', cond, then, else: otherwise }, then);
        block(s.then);
        const thenReaches = reachable;
        finish({ kind: 'goto', target: join }, otherwise);
        reachable = true;
        if (s.else) block(s.else);
        const elseReaches = reachable;
        finish({ kind: 'goto', target: join }, join);
        reachable = thenReaches || elseReaches;
        return;
      }
      case 'while': {
        const head = newBlock();
        finish({ kind: 'goto', target: head }, head);
        const cond = condition(s.cond);
        const body = newBlock();
        const exit = newBlock();
        finish({ kind: 'branch', cond, then: body, else: exit }, body);
        block(s.body);
        finish({ kind: 'goto', target: head }, exit);
        // Tiny has no `break`, so only a false condition leaves a loop.
        reachable = !(cond.kind === 'const' && cond.value === true);
        return;
      }
    }
  };

  block(f.body);
  if (reachable) throw new CompileError('the end of a function is reachable', f.pos);
  return { params: f.params.map((p) => p.type), result: f.result, locals, blocks };
}
