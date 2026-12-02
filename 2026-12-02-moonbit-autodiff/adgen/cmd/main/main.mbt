///|
/// Usage: adgen <input.mbt> <output.mbt>
fn main {
  let args = @env.args()
  if args.length() < 3 {
    println("usage: adgen <input.mbt> <output.mbt>")
    @env.exit(2)
  }
  let input = args[args.length() - 2]
  let output = args[args.length() - 1]
  try {
    let src = @fs.read_file_to_string(input)
    let name = match input.rev_find("/") {
      Some(i) => input.unsafe_substring(start=i + 1, end=input.length())
      None => input
    }
    let code = @adgen.generate(src, source_name=name)
    @fs.write_string_to_file(output, code)
  } catch {
    @adgen.ParseError(msg) => {
      println("adgen: \{input}: \{msg}")
      @env.exit(1)
    }
    e => {
      println("adgen: \{e}")
      @env.exit(1)
    }
  }
}
