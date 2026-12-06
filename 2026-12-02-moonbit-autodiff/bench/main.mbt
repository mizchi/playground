///|
/// usage: bench <rosen|layer> <primal|rev|fwd> <n> <reps>
fn main {
  let args = @env.args()
  let k = args.length()
  let which = args[k - 4]
  let mode = args[k - 3]
  let n = try! @string.parse_int(args[k - 2])
  let reps = try! @string.parse_int(args[k - 1])
  let mut sink = 0.0
  let t0 = @env.now()
  if which == "rosen" {
    let xs = Array::makei(n, fn(i) { 0.5 + 0.001 * (i % 100).to_double() })
    let g = Array::make(n, 0.0)
    let dir = Array::make(n, 1.0)
    for _ in 0..<reps {
      match mode {
        "primal" => sink += rosen(xs)
        "rev" => sink += d_rosen(xs, g, 1.0)
        _ => sink += t_rosen(xs, dir).1
      }
    }
  } else {
    // n x n weights
    let w = Array::makei(n * n, fn(i) { 0.001 * ((i % 17) - 8).to_double() })
    let x = Array::makei(n, fn(i) { 0.01 * (i % 13).to_double() })
    let g = Array::make(n * n, 0.0)
    for _ in 0..<reps {
      match mode {
        "primal" => sink += layer(w, x)
        _ => sink += d_layer(w, g, x, 1.0)
      }
    }
  }
  let ms = (@env.now() - t0).to_double() / reps.to_double()
  println("\{which} \{mode} n=\{n}: \{ms} ms/call (sink \{sink})")
}
