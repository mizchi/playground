// Nested arrays: a row `m[i]` is a reference into the matrix (as in MoonBit);
// its tangent / adjoint is the same row of the matrix's shadow.

// matrix-vector product, row refs, nested writes
#autodiff.reverse(d_quad, Duplicated, Duplicated, Active)
#autodiff.forward(t_quad, Dual, Dual, Dual)
pub fn quad(m : Array[Array[Double]], x : Array[Double]) -> Double {
  let mut s = 0.0
  for i in 0..<m.length() {
    let row = m[i]
    let mut acc = 0.0
    for j in 0..<row.length() {
      acc += row[j] * x[j]
    }
    s += x[i] * acc + @math.sin(m[i][i])
  }
  s
}

// builds a matrix locally, writes into its rows, swaps rows
#autodiff.reverse(d_build, Duplicated, Active)
#autodiff.forward(t_build, Dual, Dual)
pub fn build(x : Array[Double]) -> Double {
  let n = x.length()
  let a = Array::makei(n, fn(i) { Array::make(n, x[i]) })
  for i in 0..<n {
    for j in 0..<n {
      a[i][j] *= x[j] + 1.0
      a[i][j] += 0.1 * i.to_double()
    }
  }
  let tmp = a[0]
  a[0] = a[n - 1]
  a[n - 1] = tmp
  let lit = [[x[0], 2.0], [x[1] * x[1], 3.0]]
  let mut s = lit[1][0] * lit[0][1]
  for row in a {
    for v in row {
      s += v * v
    }
  }
  s + a[0][1] * 3.0
}

// writes into a nested parameter in a loop
#autodiff.reverse(d_relax, Duplicated, Active, Active)
#autodiff.forward(t_relax, Dual, Dual, Dual)
pub fn relax(g : Array[Array[Double]], k : Double) -> Double {
  for it in 0..<3 {
    for i in 1..<(g.length() - 1) {
      let r = g[i]
      for j in 0..<r.length() {
        r[j] = 0.5 * r[j] + 0.25 * k * (g[i - 1][j] + g[i + 1][j])
      }
    }
    ignore(it)
  }
  let mut s = 0.0
  for r in g {
    s += r.fold(init=0.0, fn(a, v) { a + v * v })
  }
  s
}
