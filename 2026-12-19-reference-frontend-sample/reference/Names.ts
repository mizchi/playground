// Names: which function each call means, and which variable each name means.
// RULES.md, "Names", says the same in prose.

import type { BinaryOp, Expr, FnDecl, Pos, Program, Stmt, Type } from '../spec/syntax.ts';
import { finding } from '../spec/findings.ts';
import { invalid } from './Failures.ts';

// A variable is a number, counted from 0 in each function. Parameters come first.
export type NExpr =
  | { kind: 'int'; value: number; pos: Pos }
  | { kind: 'bool'; value: boolean; pos: Pos }
  | { kind: 'var'; variable: number; pos: Pos }
  | { kind: 'unary'; op: '-' | '!'; arg: NExpr; pos: Pos }
  | { kind: 'binary'; op: BinaryOp; left: NExpr; right: NExpr; pos: Pos }
  | { kind: 'call'; fn: string; args: NExpr[]; pos: Pos };

export type NStmt =
  | { kind: 'let'; variable: number; type: Type | undefined; init: NExpr; pos: Pos }
  | { kind: 'assign'; variable: number; value: NExpr; pos: Pos }
  | { kind: 'if'; cond: NExpr; then: NStmt[]; else: NStmt[] | undefined; pos: Pos }
  | { kind: 'while'; cond: NExpr; body: NStmt[]; pos: Pos }
  | { kind: 'return'; value: NExpr; pos: Pos }
  | { kind: 'print'; value: NExpr; pos: Pos }
  | { kind: 'expr'; value: NExpr; pos: Pos };

export type NFn = {
  name: string;
  params: Type[];
  result: Type;
  body: NStmt[];
  names: string[]; // each variable's name, for messages
  pos: Pos;
};

export type Resolved = { fns: Map<string, NFn> };

// A scope maps a name to the variable it last declared.
type Scope = Map<string, number>;

export function resolve(program: Program): Resolved {
  const fns = new Map<string, NFn>();
  const declared = new Set<string>();
  for (const f of program.fns) {
    if (declared.has(f.name)) throw invalid(finding('function-defined-twice', { name: f.name }, f.pos));
    declared.add(f.name);
  }
  if (!declared.has('main')) throw invalid(finding('no-main', {}));
  for (const f of program.fns) fns.set(f.name, resolveFn(f, declared));
  return { fns };
}

function resolveFn(f: FnDecl, functions: Set<string>): NFn {
  const names: string[] = [];
  const declare = (scope: Scope, name: string): number => {
    names.push(name);
    scope.set(name, names.length - 1);
    return names.length - 1;
  };

  const outermost: Scope = new Map();
  for (const p of f.params) {
    if (outermost.has(p.name)) throw invalid(finding('parameter-named-twice', { name: p.name }, p.pos));
    declare(outermost, p.name);
  }

  // The innermost scope is last.
  const seenIn = (scopes: Scope[], name: string, pos: Pos): number => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const v = scopes[i].get(name);
      if (v !== undefined) return v;
    }
    throw invalid(finding('unknown-variable', { name }, pos));
  };

  const expr = (scopes: Scope[], e: Expr): NExpr => {
    switch (e.kind) {
      case 'int':
      case 'bool':
        return e;
      case 'var': return { kind: 'var', variable: seenIn(scopes, e.name, e.pos), pos: e.pos };
      case 'unary': return { kind: 'unary', op: e.op, arg: expr(scopes, e.arg), pos: e.pos };
      case 'binary':
        return { kind: 'binary', op: e.op, left: expr(scopes, e.left), right: expr(scopes, e.right), pos: e.pos };
      case 'call':
        if (!functions.has(e.callee)) throw invalid(finding('unknown-function', { name: e.callee }, e.pos));
        return { kind: 'call', fn: e.callee, args: e.args.map((a) => expr(scopes, a)), pos: e.pos };
    }
  };

  // A block opens a scope, and its `let`s declare in it.
  const block = (scopes: Scope[], body: Stmt[]): NStmt[] => {
    const inner = [...scopes, new Map()];
    return body.map((s) => stmt(inner, s));
  };

  const stmt = (scopes: Scope[], s: Stmt): NStmt => {
    switch (s.kind) {
      case 'let': {
        // The value is resolved first, so `let x = x + 1;` reads the earlier `x`.
        const init = expr(scopes, s.init);
        return { kind: 'let', variable: declare(scopes[scopes.length - 1], s.name), type: s.type, init, pos: s.pos };
      }
      case 'assign':
        return { kind: 'assign', variable: seenIn(scopes, s.name, s.pos), value: expr(scopes, s.value), pos: s.pos };
      case 'if':
        return {
          kind: 'if',
          cond: expr(scopes, s.cond),
          then: block(scopes, s.then),
          else: s.else && block(scopes, s.else),
          pos: s.pos,
        };
      case 'while': return { kind: 'while', cond: expr(scopes, s.cond), body: block(scopes, s.body), pos: s.pos };
      case 'return':
      case 'print':
      case 'expr':
        return { kind: s.kind, value: expr(scopes, s.value), pos: s.pos };
    }
  };

  const body = block([outermost], f.body);
  return { name: f.name, params: f.params.map((p) => p.type), result: f.result, body, names, pos: f.pos };
}
