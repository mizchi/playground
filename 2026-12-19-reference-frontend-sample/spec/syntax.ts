import type { Finding } from './findings.ts';
import { finding } from './findings.ts';
import type { Limits } from './limits.ts';
import { DEFAULT_LIMITS, LimitReached } from './limits.ts';

// The grammar of Tiny, as a parser. Both front ends start from this tree,
// so neither of them owns the grammar. RULES.md gives the same rules in prose.

export type Type = 'int' | 'bool';
export type Pos = { line: number; col: number };

export type BinaryOp =
  | '+' | '-' | '*' | '/' | '%'
  | '==' | '!=' | '<' | '<=' | '>' | '>='
  | '&&' | '||';

export type Expr =
  | { kind: 'int'; value: number; pos: Pos }
  | { kind: 'bool'; value: boolean; pos: Pos }
  | { kind: 'var'; name: string; pos: Pos }
  | { kind: 'unary'; op: '-' | '!'; arg: Expr; pos: Pos }
  | { kind: 'binary'; op: BinaryOp; left: Expr; right: Expr; pos: Pos }
  | { kind: 'call'; callee: string; args: Expr[]; pos: Pos };

export type Stmt =
  | { kind: 'let'; name: string; type: Type | undefined; init: Expr; pos: Pos }
  | { kind: 'assign'; name: string; value: Expr; pos: Pos }
  | { kind: 'if'; cond: Expr; then: Stmt[]; else: Stmt[] | undefined; pos: Pos }
  | { kind: 'while'; cond: Expr; body: Stmt[]; pos: Pos }
  | { kind: 'return'; value: Expr; pos: Pos }
  | { kind: 'print'; value: Expr; pos: Pos }
  | { kind: 'expr'; value: Expr; pos: Pos };

export type Param = { name: string; type: Type; pos: Pos };
export type FnDecl = { name: string; params: Param[]; result: Type; body: Stmt[]; pos: Pos };
export type Program = { fns: FnDecl[] };

// A parse error is always a verdict: the program is invalid.
export class ParseError extends Error {
  finding: Finding;
  constructor(f: Finding) {
    super(`${f.pos?.line}:${f.pos?.col}: ${f.code}`);
    this.finding = f;
  }
}

type Token = { kind: 'word' | 'number' | 'punct' | 'eof'; text: string; pos: Pos };

const KEYWORDS = new Set(['fn', 'let', 'if', 'else', 'while', 'return', 'print', 'true', 'false', 'int', 'bool']);
// Longer first, so that `<=` isn't read as `<` and `=`.
const PUNCTS = ['->', '==', '!=', '<=', '>=', '&&', '||', '(', ')', '{', '}', ',', ':', ';', '=', '+', '-', '*', '/', '%', '<', '>', '!'];
export const MAX_LITERAL = 2 ** 31 - 1;

export function lex(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const advance = (n: number) => {
    for (let k = 0; k < n; k++) {
      if (source[i] === '\n') { line++; col = 1; } else { col++; }
      i++;
    }
  };
  const word = /[A-Za-z_][A-Za-z0-9_]*/y;
  const number = /[0-9]+/y;
  while (i < source.length) {
    if (/\s/.test(source[i])) { advance(1); continue; }
    if (source.startsWith('//', i)) {
      while (i < source.length && source[i] !== '\n') advance(1);
      continue;
    }
    const pos = { line, col };
    word.lastIndex = i;
    number.lastIndex = i;
    const w = word.exec(source);
    if (w) { tokens.push({ kind: 'word', text: w[0], pos }); advance(w[0].length); continue; }
    const n = number.exec(source);
    if (n) { tokens.push({ kind: 'number', text: n[0], pos }); advance(n[0].length); continue; }
    const p = PUNCTS.find((p) => source.startsWith(p, i));
    if (p) { tokens.push({ kind: 'punct', text: p, pos }); advance(p.length); continue; }
    throw new ParseError(finding('unexpected-character', { character: JSON.stringify(source[i]) }, pos));
  }
  tokens.push({ kind: 'eof', text: '<end>', pos: { line, col } });
  return tokens;
}

const LEVELS: BinaryOp[][] = [
  ['||'],
  ['&&'],
  ['==', '!=', '<', '<=', '>', '>='],
  ['+', '-'],
  ['*', '/', '%'],
];

export function parse(source: string, limits: Limits = DEFAULT_LIMITS): Program {
  const tokens = lex(source);
  let k = 0;
  // How deep the parser has recursed into expressions. It guards the parser's own stack.
  let nesting = 0;
  const nested = <A>(parse: () => A): A => {
    if (++nesting > limits.nesting) throw new LimitReached('nesting');
    try {
      return parse();
    } finally {
      nesting--;
    }
  };
  const peek = () => tokens[k];
  const next = () => tokens[k++];
  const is = (text: string) => peek().kind !== 'eof' && peek().kind !== 'number' && peek().text === text;
  const expect = (text: string) => {
    if (!is(text)) throw new ParseError(finding('expected-token', { expected: text, found: peek().text }, peek().pos));
    return next();
  };
  const name = (): string => {
    const t = peek();
    if (t.kind !== 'word' || KEYWORDS.has(t.text)) throw new ParseError(finding('expected-name', { found: t.text }, t.pos));
    return next().text;
  };
  const type = (): Type => {
    if (is('int') || is('bool')) return next().text as Type;
    throw new ParseError(finding('expected-type', { found: peek().text }, peek().pos));
  };

  const block = (): Stmt[] => {
    expect('{');
    const body: Stmt[] = [];
    while (!is('}')) {
      if (peek().kind === 'eof') throw new ParseError(finding('expected-token', { expected: '}', found: '<end>' }, peek().pos));
      body.push(stmt());
    }
    expect('}');
    return body;
  };

  const stmt = (): Stmt => {
    const pos = peek().pos;
    if (is('let')) {
      next();
      const n = name();
      let t: Type | undefined;
      if (is(':')) { next(); t = type(); }
      expect('=');
      const init = expr();
      expect(';');
      return { kind: 'let', name: n, type: t, init, pos };
    }
    if (is('if')) {
      next();
      const cond = expr();
      const then = block();
      let otherwise: Stmt[] | undefined;
      if (is('else')) {
        next();
        otherwise = is('if') ? [stmt()] : block();
      }
      return { kind: 'if', cond, then, else: otherwise, pos };
    }
    if (is('while')) {
      next();
      const cond = expr();
      return { kind: 'while', cond, body: block(), pos };
    }
    if (is('return') || is('print')) {
      const kind = next().text as 'return' | 'print';
      const value = expr();
      expect(';');
      return { kind, value, pos };
    }
    if (peek().kind === 'word' && tokens[k + 1].text === '=' && tokens[k + 1].kind === 'punct') {
      const n = name();
      next();
      const value = expr();
      expect(';');
      return { kind: 'assign', name: n, value, pos };
    }
    const value = expr();
    expect(';');
    return { kind: 'expr', value, pos };
  };

  const expr = (): Expr => nested(() => binary(0));

  const binary = (level: number): Expr => {
    if (level === LEVELS.length) return unary();
    let left = binary(level + 1);
    while (peek().kind === 'punct' && (LEVELS[level] as string[]).includes(peek().text)) {
      const pos = peek().pos;
      const op = next().text as BinaryOp;
      const right = binary(level + 1);
      left = { kind: 'binary', op, left, right, pos };
    }
    return left;
  };

  const unary = (): Expr => {
    const pos = peek().pos;
    if (is('-') || is('!')) {
      const op = next().text as '-' | '!';
      return { kind: 'unary', op, arg: nested(unary), pos };
    }
    return primary();
  };

  const primary = (): Expr => {
    const t = peek();
    if (t.kind === 'number') {
      next();
      const value = Number(t.text);
      if (value > MAX_LITERAL) throw new ParseError(finding('literal-too-large', { literal: t.text }, t.pos));
      return { kind: 'int', value, pos: t.pos };
    }
    if (is('true') || is('false')) {
      next();
      return { kind: 'bool', value: t.text === 'true', pos: t.pos };
    }
    if (is('(')) {
      next();
      const e = expr();
      expect(')');
      return e;
    }
    const n = name();
    if (!is('(')) return { kind: 'var', name: n, pos: t.pos };
    next();
    const args: Expr[] = [];
    while (!is(')')) {
      args.push(expr());
      if (!is(')')) expect(',');
    }
    expect(')');
    return { kind: 'call', callee: n, args, pos: t.pos };
  };

  const fns: FnDecl[] = [];
  while (peek().kind !== 'eof') {
    const pos = expect('fn').pos;
    const n = name();
    expect('(');
    const params: Param[] = [];
    while (!is(')')) {
      const ppos = peek().pos;
      const pn = name();
      expect(':');
      params.push({ name: pn, type: type(), pos: ppos });
      if (!is(')')) expect(',');
    }
    expect(')');
    expect('->');
    const result = type();
    fns.push({ name: n, params, result, body: block(), pos });
  }
  return { fns };
}
