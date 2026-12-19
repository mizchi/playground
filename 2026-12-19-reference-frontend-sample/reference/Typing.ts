// Typing: the type of each expression, and whether each function's end can be reached.
// RULES.md, "Types" and "Functions", says the same in prose.

import type { BinaryOp, Pos, Type } from '../spec/syntax.ts';
import { finding } from '../spec/findings.ts';
import type { Limits } from '../spec/limits.ts';
import { invalid, noFuel, undecided } from './Failures.ts';
import type { NExpr, NFn, NStmt, Resolved } from './Names.ts';

export type TExpr =
  | { kind: 'const'; value: number | boolean; type: Type }
  | { kind: 'var'; variable: number; type: Type }
  | { kind: 'unary'; op: '-' | '!'; arg: TExpr; type: Type }
  | { kind: 'binary'; op: BinaryOp; left: TExpr; right: TExpr; type: Type }
  | { kind: 'call'; fn: string; args: TExpr[]; type: Type };

export type TStmt =
  | { kind: 'let'; variable: number; init: TExpr }
  | { kind: 'assign'; variable: number; value: TExpr }
  | { kind: 'if'; cond: TExpr; then: TStmt[]; else: TStmt[] }
  | { kind: 'while'; cond: TExpr; body: TStmt[] }
  | { kind: 'return'; value: TExpr }
  | { kind: 'print'; value: TExpr }
  | { kind: 'expr'; value: TExpr };

export type TFn = { name: string; params: Type[]; result: Type; variables: Type[]; body: TStmt[] };

// What each operator takes and gives. `==` and `!=` take two of any one type.
const OPERATORS: Record<BinaryOp, { takes: Type | 'same'; gives: Type }> = {
  '+': { takes: 'int', gives: 'int' },
  '-': { takes: 'int', gives: 'int' },
  '*': { takes: 'int', gives: 'int' },
  '/': { takes: 'int', gives: 'int' },
  '%': { takes: 'int', gives: 'int' },
  '<': { takes: 'int', gives: 'bool' },
  '<=': { takes: 'int', gives: 'bool' },
  '>': { takes: 'int', gives: 'bool' },
  '>=': { takes: 'int', gives: 'bool' },
  '==': { takes: 'same', gives: 'bool' },
  '!=': { takes: 'same', gives: 'bool' },
  '&&': { takes: 'bool', gives: 'bool' },
  '||': { takes: 'bool', gives: 'bool' },
};

export function typeProgram(resolved: Resolved, limits: Limits): TFn[] {
  const main = resolved.fns.get('main')!;
  if (main.params.length !== 0 || main.result !== 'int') throw invalid(finding('main-signature', {}, main.pos));
  return [...resolved.fns.values()].map((f) => typeFn(resolved, f, limits.depth));
}

// FUEL is how deep `infer` may recurse.
function typeFn(resolved: Resolved, f: NFn, FUEL: number): TFn {
  // A variable's type is known once its `let` is typed, and a `let` comes before any use.
  const variables: Type[] = [...f.params];

  const infer = (e: NExpr, fuel: number): TExpr => {
    if (fuel === 0) throw noFuel('depth');
    switch (e.kind) {
      case 'int': return { kind: 'const', value: e.value, type: 'int' };
      case 'bool': return { kind: 'const', value: e.value, type: 'bool' };
      case 'var': return { kind: 'var', variable: e.variable, type: variables[e.variable] };
      case 'unary': {
        const arg = infer(e.arg, fuel - 1);
        const type: Type = e.op === '-' ? 'int' : 'bool';
        if (arg.type !== type) throw invalid(finding('operand-type', { op: e.op, wants: type }, e.pos));
        return { kind: 'unary', op: e.op, arg, type };
      }
      case 'binary': {
        const left = infer(e.left, fuel - 1);
        const right = infer(e.right, fuel - 1);
        const rule = OPERATORS[e.op];
        if (rule.takes === 'same') {
          if (left.type !== right.type) throw invalid(finding('compares-different-types', { op: e.op, left: left.type, right: right.type }, e.pos));
        } else if (left.type !== rule.takes || right.type !== rule.takes) {
          throw invalid(finding('operand-type', { op: e.op, wants: rule.takes }, e.pos));
        }
        return { kind: 'binary', op: e.op, left, right, type: rule.gives };
      }
      case 'call': {
        const callee = resolved.fns.get(e.fn)!;
        if (callee.params.length !== e.args.length) throw invalid(finding('argument-count', { name: e.fn, wants: String(callee.params.length), found: String(e.args.length) }, e.pos));
        const args = e.args.map((a, i) => {
          const t = infer(a, fuel - 1);
          if (t.type !== callee.params[i]) throw invalid(finding('argument-type', { name: e.fn, index: String(i + 1), wants: callee.params[i] }, a.pos));
          return t;
        });
        return { kind: 'call', fn: e.fn, args, type: callee.result };
      }
    }
  };

  const condition = (e: NExpr): TExpr => {
    const t = infer(e, FUEL);
    if (t.type !== 'bool') throw invalid(finding('condition-not-bool', { found: t.type }, e.pos));
    return t;
  };

  const stmt = (s: NStmt): TStmt => {
    switch (s.kind) {
      case 'let': {
        const init = infer(s.init, FUEL);
        if (s.type && s.type !== init.type) throw invalid(finding('let-type-differs', { declared: s.type, found: init.type }, s.pos));
        variables[s.variable] = init.type;
        return { kind: 'let', variable: s.variable, init };
      }
      case 'assign': {
        const value = infer(s.value, FUEL);
        if (value.type !== variables[s.variable]) throw invalid(finding('assignment-changes-type', { name: f.names[s.variable], has: variables[s.variable], found: value.type }, s.pos));
        return { kind: 'assign', variable: s.variable, value };
      }
      case 'if': return { kind: 'if', cond: condition(s.cond), then: s.then.map(stmt), else: (s.else ?? []).map(stmt) };
      case 'while': return { kind: 'while', cond: condition(s.cond), body: s.body.map(stmt) };
      case 'return': {
        const value = infer(s.value, FUEL);
        if (value.type !== f.result) throw invalid(finding('return-type', { wants: f.result }, s.pos));
        return { kind: 'return', value };
      }
      case 'print':
      case 'expr':
        return { kind: s.kind, value: infer(s.value, FUEL) };
    }
  };

  const body = f.body.map(stmt);
  if (!returns(body)) {
    if (f.body.some(hasWhile)) throw undecided('the end of a function follows a `while` that may never end', f.pos);
    throw invalid(finding('end-reachable', { name: f.name }, f.pos));
  }
  return { name: f.name, params: f.params, result: f.result, variables, body };
}

// A block returns if one of its statements does. An `if` returns if both of its blocks do.
// A `while` never returns, since its condition may be false at the start.
export function returns(body: TStmt[]): boolean {
  return body.some((s) => s.kind === 'return' || (s.kind === 'if' && returns(s.then) && returns(s.else)));
}

// The compiler knows that a `while` whose condition folds to `true` never ends.
// The reference doesn't state folding, so where a `while` might be such a loop
// it refuses to decide, rather than call a program invalid that the compiler accepts.
function hasWhile(s: NStmt): boolean {
  if (s.kind === 'while') return true;
  if (s.kind === 'if') return s.then.some(hasWhile) || (s.else ?? []).some(hasWhile);
  return false;
}
