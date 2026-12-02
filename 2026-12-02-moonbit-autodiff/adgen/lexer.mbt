///|
/// Token kinds produced by the (MoonBit-subset) lexer.
#derive(Eq, Debug)
pub(all) enum TokKind {
  Ident
  PkgIdent
  IntLit
  FloatLit
  StrLit
  CharLit
  Sym
  EOF
}

///|
#derive(Debug)
pub(all) struct Token {
  kind : TokKind
  text : String
  line : Int32
  nl_before : Bool
}

///|
fn is_ident_start(c : Char) -> Bool {
  (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_'
}

///|
fn is_ident_char(c : Char) -> Bool {
  is_ident_start(c) || (c >= '0' && c <= '9')
}

///|
fn is_digit(c : Char) -> Bool {
  c >= '0' && c <= '9'
}

///|
let multi_syms : Array[String] = [
  "..<=", "..<", "..=", "...", "->", "=>", "==", "!=", "<=", ">=", "&&", "||", "+=",
  "-=", "*=", "/=", "%=", "::", "|>", "..",
]

///|
/// Tokenize a whole MoonBit source file. Comments are dropped, string-ish
/// literals are kept as opaque tokens so that brace matching stays correct.
pub fn tokenize(src : String) -> Array[Token] {
  let cs : Array[Char] = src.iter().collect()
  let n = cs.length()
  let toks : Array[Token] = []
  let mut i = 0
  let mut line = 1
  let mut nl = true
  fn slice(a : Int32, b : Int32) -> String {
    let sb = StringBuilder()
    for k in a..<b {
      sb.write_char(cs[k])
    }
    sb.to_string()
  }

  while i < n {
    let c = cs[i]
    if c == '\n' {
      line += 1
      nl = true
      i += 1
      continue
    }
    if c == ' ' || c == '\t' || c == '\r' {
      i += 1
      continue
    }
    // line comments (also covers `///|` block separators)
    if c == '/' && i + 1 < n && cs[i + 1] == '/' {
      while i < n && cs[i] != '\n' {
        i += 1
      }
      continue
    }
    // multi-line string lines: `#|...` and `$|...`
    if (c == '#' || c == '$') && i + 1 < n && cs[i + 1] == '|' {
      let st = i
      while i < n && cs[i] != '\n' {
        i += 1
      }
      toks.push({ kind: StrLit, text: slice(st, i), line, nl_before: nl, })
      nl = false
      continue
    }
    if c == '"' {
      let st = i
      i += 1
      while i < n && cs[i] != '"' {
        if cs[i] == '\\' {
          i += 1
        }
        if i < n && cs[i] == '\n' {
          line += 1
        }
        i += 1
      }
      i += 1
      toks.push({ kind: StrLit, text: slice(st, i), line, nl_before: nl, })
      nl = false
      continue
    }
    if c == '\'' {
      let st = i
      i += 1
      while i < n && cs[i] != '\'' {
        if cs[i] == '\\' {
          i += 1
        }
        i += 1
      }
      i += 1
      toks.push({ kind: CharLit, text: slice(st, i), line, nl_before: nl, })
      nl = false
      continue
    }
    if is_digit(c) {
      let st = i
      let mut is_float = false
      if c == '0' && i + 1 < n && (cs[i + 1] == 'x' || cs[i + 1] == 'X') {
        i += 2
        while i < n && is_ident_char(cs[i]) {
          i += 1
        }
      } else {
        while i < n && (is_digit(cs[i]) || cs[i] == '_') {
          i += 1
        }
        if i + 1 < n && cs[i] == '.' && is_digit(cs[i + 1]) {
          is_float = true
          i += 1
          while i < n && (is_digit(cs[i]) || cs[i] == '_') {
            i += 1
          }
        } else if i + 1 < n &&
          cs[i] == '.' &&
          cs[i + 1] != '.' &&
          !is_ident_start(cs[i + 1]) {
          // `1.` style literal
          is_float = true
          i += 1
        }
        if i < n && (cs[i] == 'e' || cs[i] == 'E') {
          let save = i
          i += 1
          if i < n && (cs[i] == '+' || cs[i] == '-') {
            i += 1
          }
          if i < n && is_digit(cs[i]) {
            is_float = true
            while i < n && is_digit(cs[i]) {
              i += 1
            }
          } else {
            i = save
          }
        }
        // integer suffixes such as 1L, 1U, 1N
        while i < n && is_ident_char(cs[i]) {
          i += 1
        }
      }
      toks.push({
        kind: if is_float {
          FloatLit
        } else {
          IntLit
        },
        text: slice(st, i),
        line,
        nl_before: nl,
      })
      nl = false
      continue
    }
    if c == '@' && i + 1 < n && is_ident_start(cs[i + 1]) {
      let st = i
      i += 1
      while i < n && (is_ident_char(cs[i]) || cs[i] == '/') {
        i += 1
      }
      toks.push({ kind: PkgIdent, text: slice(st, i), line, nl_before: nl, })
      nl = false
      continue
    }
    if is_ident_start(c) {
      let st = i
      while i < n && is_ident_char(cs[i]) {
        i += 1
      }
      toks.push({ kind: Ident, text: slice(st, i), line, nl_before: nl, })
      nl = false
      continue
    }
    let mut matched = false
    for s in multi_syms {
      let len = s.length()
      if i + len <= n && slice(i, i + len) == s {
        toks.push({ kind: Sym, text: s, line, nl_before: nl, })
        i += len
        matched = true
        break
      }
    }
    if !matched {
      toks.push({ kind: Sym, text: c.to_string(), line, nl_before: nl, })
      i += 1
    }
    nl = false
  }
  toks.push({ kind: EOF, text: "<eof>", line, nl_before: true, })
  toks
}
