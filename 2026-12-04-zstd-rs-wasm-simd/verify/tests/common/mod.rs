//! 差分テストで共有する生成器と比較。

#![allow(dead_code)]

use proptest::prelude::*;
use proptest::test_runner::TestCaseError;
use proptest::test_runner::Config as ProptestConfig;
use verify::{Mutation, Outcome, synth};

/// ケース数を `PROPTEST_CASES` から読んだ設定。
/// proptest は wasm32 では環境変数を読まないため、自前で読んで渡す
pub fn config() -> ProptestConfig {
    let cases = std::env::var("PROPTEST_CASES").ok().and_then(|v| v.parse().ok()).unwrap_or(256);
    ProptestConfig { cases, failure_persistence: None, ..ProptestConfig::default() }
}

// ---- 入力の生成 ----

pub fn data() -> impl Strategy<Value = Vec<u8>> {
    prop_oneof![
        3 => prop::collection::vec(any::<u8>(), 0..512),
        6 => (any::<u64>(), 0usize..8192).prop_map(|(s, n)| synth(s, n)),
        1 => (any::<u64>(), 100_000usize..400_000).prop_map(|(s, n)| synth(s, n)),
    ]
}

pub fn mutations() -> impl Strategy<Value = Vec<Mutation>> {
    let one = prop_oneof![
        4 => (any::<usize>(), any::<u8>()).prop_map(|(p, b)| Mutation::Flip(p, b)),
        3 => (any::<usize>(), any::<u8>()).prop_map(|(p, v)| Mutation::Set(p, v)),
        1 => any::<usize>().prop_map(Mutation::Truncate),
        1 => (any::<usize>(), any::<usize>()).prop_map(|(p, l)| Mutation::Delete(p, l)),
        1 => (any::<usize>(), any::<usize>()).prop_map(|(p, l)| Mutation::Duplicate(p, l)),
    ];
    prop::collection::vec(one, 1..6)
}

// ---- 比較 ----

/// 長いバイト列をそのまま出さず、長さと最初の不一致位置だけを表示する
fn describe(o: &Outcome) -> String {
    match o {
        Outcome::Ok(v) => format!("Ok(len={})", v.len()),
        Outcome::Err(e) => format!("Err({})", truncate(e)),
        Outcome::Panic(p) => format!("PANIC({p})"),
    }
}

fn truncate(s: &str) -> &str {
    &s[..s.len().min(200)]
}

fn first_diff(a: &[u8], b: &[u8]) -> Option<usize> {
    a.iter().zip(b).position(|(x, y)| x != y).or((a.len() != b.len()).then(|| a.len().min(b.len())))
}

pub fn agree(what: &str, base: &Outcome, simd: &Outcome) -> Result<(), TestCaseError> {
    if simd.is_panic() || base.is_panic() {
        return Err(TestCaseError::fail(format!(
            "{what}: パニック base={} simd={}",
            describe(base),
            describe(simd)
        )));
    }
    if base != simd {
        let detail = match (base, simd) {
            (Outcome::Ok(a), Outcome::Ok(b)) => format!(" 最初の不一致位置={:?}", first_diff(a, b)),
            _ => String::new(),
        };
        return Err(TestCaseError::fail(format!(
            "{what}: 不一致 base={} simd={}{detail}",
            describe(base),
            describe(simd)
        )));
    }
    Ok(())
}

pub fn expect_ok(what: &str, o: &Outcome, expected: &[u8]) -> Result<(), TestCaseError> {
    match o {
        Outcome::Ok(v) if v == expected => Ok(()),
        _ => Err(TestCaseError::fail(format!(
            "{what}: 期待 Ok(len={}) 実際 {}",
            expected.len(),
            describe(o)
        ))),
    }
}

