// The limits that both front ends obey. A limit is no rule of the language:
// a program that meets one is neither valid nor invalid, and a front end says
// which limit it met and how to raise it.
//
// "Refused" has to hold at every larger limit. So a program that is accepted
// at the defaults is accepted, or meets a limit, under any smaller ones, and is
// never refused. tests/ladder.ts checks that.

export type Limits = {
  nesting: number; // how deep the parser may recurse, which guards its stack
  depth: number; // how deep a front end may recurse into an expression
};

export const DEFAULT_LIMITS: Limits = { nesting: 1000, depth: 200 };

// The command-line flag that raises each limit.
export const FLAGS: Record<keyof Limits, string> = { nesting: '--nesting', depth: '--depth' };

export class LimitReached extends Error {
  limit: keyof Limits;
  constructor(limit: keyof Limits) {
    super(`the ${limit} limit was met: raise it with ${FLAGS[limit]}`);
    this.limit = limit;
  }
}
