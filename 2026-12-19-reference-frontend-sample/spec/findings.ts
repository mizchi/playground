// What a front end can find wrong with a program, as data.
//
// Each finding has a code, which is unique and never renamed: tests and tools
// match on it, never on words. Its fields are named here, and its sentence and
// its advice are made from them. ERRORS.md is made from this table by
// `node tools/codes.ts --write`, and `npm run check` fails if they differ.

import type { Pos } from './syntax.ts';

type Declaration = {
  phase: 'syntax' | 'names' | 'types' | 'compiler';
  means: string; // for ERRORS.md
  fields: Record<string, string>; // each field's meaning
  says: (f: Record<string, string>) => string;
  advice: (f: Record<string, string>) => string; // one imperative clause that stands by itself
};

export const FINDINGS = {
  'unexpected-character': {
    phase: 'syntax',
    means: 'The text has a character that starts no token.',
    fields: { character: 'the character, quoted' },
    says: (f) => `${f.character} starts no token`,
    advice: (f) => `take ${f.character} out`,
  },
  'expected-token': {
    phase: 'syntax',
    means: 'The parser needed one token and found another.',
    fields: { expected: 'the token it needed', found: 'the token it found, or `<end>`' },
    says: (f) => `\`${f.expected}\` is missing before \`${f.found}\``,
    advice: (f) => `write \`${f.expected}\` before \`${f.found}\``,
  },
  'expected-name': {
    phase: 'syntax',
    means: 'The parser needed a name, and found a keyword or a symbol.',
    fields: { found: 'what it found' },
    says: (f) => `\`${f.found}\` is no name`,
    advice: (f) => `write a name in place of \`${f.found}\``,
  },
  'expected-type': {
    phase: 'syntax',
    means: 'The parser needed `int` or `bool`.',
    fields: { found: 'what it found' },
    says: (f) => `\`${f.found}\` is no type`,
    advice: (f) => `write \`int\` or \`bool\` in place of \`${f.found}\``,
  },
  'literal-too-large': {
    phase: 'syntax',
    means: 'An integer literal is above 2147483647.',
    fields: { literal: 'the literal' },
    says: (f) => `${f.literal} doesn't fit in an int`,
    advice: () => 'write a literal of at most 2147483647',
  },
  'function-defined-twice': {
    phase: 'names',
    means: 'Two functions have one name.',
    fields: { name: 'the name' },
    says: (f) => `a function named ${f.name} is defined already`,
    advice: (f) => `rename one of the functions named ${f.name}`,
  },
  'no-main': {
    phase: 'names',
    means: 'No function is named `main`.',
    fields: {},
    says: () => 'the program has no main',
    advice: () => 'write `fn main() -> int { .. }`',
  },
  'parameter-named-twice': {
    phase: 'names',
    means: 'Two parameters of one function have one name.',
    fields: { name: 'the name' },
    says: (f) => `two parameters are named ${f.name}`,
    advice: (f) => `rename one of the parameters named ${f.name}`,
  },
  'unknown-variable': {
    phase: 'names',
    means: 'A name is read or assigned, and no `let` or parameter of an enclosing block declares it.',
    fields: { name: 'the name' },
    says: (f) => `no variable named ${f.name} is in scope here`,
    advice: (f) => `declare ${f.name} with \`let\` before this line, in this block or an enclosing one`,
  },
  'unknown-function': {
    phase: 'names',
    means: 'A call names no function of the program.',
    fields: { name: 'the name' },
    says: (f) => `no function is named ${f.name}`,
    advice: (f) => `define a function named ${f.name}`,
  },
  'main-signature': {
    phase: 'types',
    means: '`main` takes parameters, or returns something other than `int`.',
    fields: {},
    says: () => 'main has the wrong type',
    advice: () => 'declare main as `fn main() -> int`',
  },
  'operand-type': {
    phase: 'types',
    means: 'An operator is given a value of a type that it doesn\'t take.',
    fields: { op: 'the operator', wants: 'the type it takes' },
    says: (f) => `\`${f.op}\` takes ${f.wants} operands`,
    advice: (f) => `give \`${f.op}\` ${f.wants} operands`,
  },
  'compares-different-types': {
    phase: 'types',
    means: '`==` or `!=` compares an `int` with a `bool`.',
    fields: { op: 'the operator', left: 'the left side\'s type', right: 'the right side\'s type' },
    says: (f) => `\`${f.op}\` compares ${f.left} with ${f.right}`,
    advice: (f) => `make both sides of \`${f.op}\` ${f.left}s or both ${f.right}s`,
  },
  'condition-not-bool': {
    phase: 'types',
    means: 'The condition of an `if` or a `while` isn\'t a `bool`.',
    fields: { found: 'its type' },
    says: (f) => `the condition is ${f.found === 'int' ? 'an' : 'a'} ${f.found}`,
    advice: () => 'write a bool condition, such as `x != 0`',
  },
  'let-type-differs': {
    phase: 'types',
    means: 'A `let` names a type, and its value has another.',
    fields: { declared: 'the type it names', found: 'the value\'s type' },
    says: (f) => `the value is ${f.found}, and the let says ${f.declared}`,
    advice: (f) => `give the let a value of type ${f.declared}, or name ${f.found}`,
  },
  'assignment-changes-type': {
    phase: 'types',
    means: 'An assignment gives a variable a value of another type.',
    fields: { name: 'the variable', has: 'its type', found: 'the value\'s type' },
    says: (f) => `${f.name} is ${f.has}, and the value is ${f.found}`,
    advice: (f) => `assign ${f.name} a value of type ${f.has}`,
  },
  'argument-count': {
    phase: 'types',
    means: 'A call gives a function more or fewer arguments than it takes.',
    fields: { name: 'the function', wants: 'how many it takes', found: 'how many the call gives' },
    says: (f) => `${f.name} takes ${f.wants}, and the call gives ${f.found}`,
    advice: (f) => `call ${f.name} with ${f.wants} arguments`,
  },
  'argument-type': {
    phase: 'types',
    means: 'An argument\'s type differs from its parameter\'s.',
    fields: { name: 'the function', index: 'the argument, counted from 1', wants: 'the parameter\'s type' },
    says: (f) => `argument ${f.index} of ${f.name} has the wrong type`,
    advice: (f) => `give ${f.name} ${f.wants === 'int' ? 'an' : 'a'} ${f.wants} as argument ${f.index}`,
  },
  'return-type': {
    phase: 'types',
    means: 'A `return` gives a value of a type other than the function\'s result.',
    fields: { wants: 'the result type' },
    says: (f) => `the function returns ${f.wants}, and this value isn't one`,
    advice: (f) => `return ${f.wants === 'int' ? 'an' : 'a'} ${f.wants}`,
  },
  'end-reachable': {
    phase: 'types',
    means: 'Some path through a function reaches its end without a `return`.',
    fields: { name: 'the function' },
    says: (f) => `${f.name} can reach its end without returning`,
    advice: (f) => `end ${f.name} with a \`return\``,
  },
  'constant-overflow': {
    phase: 'compiler',
    means: 'An operation on constants overflows. The reference doesn\'t check this.',
    fields: {},
    says: () => 'this constant overflows',
    advice: () => 'keep the constant between -2147483648 and 2147483647',
  },
  'constant-division-by-zero': {
    phase: 'compiler',
    means: 'A division or remainder by the constant 0. The reference doesn\'t check this.',
    fields: {},
    says: () => 'this divides by zero',
    advice: () => 'divide by something other than 0',
  },
  'unreachable-statement': {
    phase: 'compiler',
    means: 'A statement follows a `return`, or a loop that never ends. The reference doesn\'t check this.',
    fields: {},
    says: () => 'no path reaches this statement',
    advice: () => 'take the unreachable statements out',
  },
} satisfies Record<string, Declaration>;

export type Code = keyof typeof FINDINGS;
export type FieldsOf<C extends Code> = { [K in keyof (typeof FINDINGS)[C]['fields']]: string };
export type Finding = { code: Code; fields: Record<string, string>; pos?: Pos };

export function finding<C extends Code>(code: C, fields: FieldsOf<C>, pos?: Pos): Finding {
  return { code, fields: fields as Record<string, string>, pos };
}

export const says = (f: Finding) => (FINDINGS[f.code] as Declaration).says(f.fields);
export const advice = (f: Finding) => (FINDINGS[f.code] as Declaration).advice(f.fields);

// The advice comes first: it is what to do.
export function render(f: Finding, file = ''): string {
  const where = f.pos ? `${file}:${f.pos.line}:${f.pos.col}` : file;
  return `${where}: ${f.code}: ${advice(f)}\n  (${says(f)})`;
}
