//! パッチの wildcopy.rs を kani で検証する。
//!
//! 対象のファイルは `#[path]` で直接読み込む (コピーしないので、パッチの内容と常に一致する)。
//! kani は x86_64 向けに検証するため、`simd128` の分岐 (`i8x16.swizzle`) ではなく
//! 表引きの分岐を検証する。swizzle 側は wasm32-wasip1 上の差分テストで確かめる。
//!
//! 実行: `cargo kani` (このディレクトリで)

#![allow(dead_code)]

extern crate alloc;

#[path = "../../../work/simd/src/wildcopy.rs"]
mod wildcopy;

#[cfg(kani)]
mod proofs {
    //! どちらの関数もバイトの値で分岐しない (コピー元の位置は位置と長さとオフセットだけで決まる)。
    //! そのため、全位置に異なる値 (ラベル) を入れて「どの位置の値がどこへ写るか」を
    //! 検証すれば、任意のデータについて検証したことになる。
    //!
    //! 調べる位置 `k` も記号値にし (すべての k について成り立つことを示す)、期待値は
    //! 閉じた式で求める。ハーネス側にループを置かないことで、展開が必要なのは
    //! wildcopy 自身のループだけになり、CBMC のメモリ不足を避けられる。

    use super::wildcopy::{SLACK, copy_literals, copy_match};

    /// 16 バイト単位の書き込みが論理的な末尾を越える最大量
    const OVERRUN: usize = 15;

    const MAX_POS: usize = 24;
    const MAX_LEN: usize = 24;
    const N: usize = MAX_POS + MAX_LEN + SLACK;

    /// 位置 i に base + i を入れた配列 (N <= 128 なので全位置が異なる)
    const fn labels(base: u8) -> [u8; N] {
        let mut a = [0u8; N];
        let mut i = 0;
        while i < N {
            a[i] = base + i as u8;
            i += 1;
        }
        a
    }
    const SRC: [u8; N] = labels(1);
    const DST: [u8; N] = labels(128);

    /// copy_match の結果が 1 バイトずつのコピーと一致し、`dst` より前と
    /// `dst + len + 15` 以降を変えない (必要な余白は実際には 15 バイト)。
    /// 1 バイトずつのコピーは周期 offset の繰り返しになるので、
    /// k in [dst, dst + len) の期待値は original[dst - offset + (k - dst) % offset]。
    ///
    /// offset を記号値にすると `16 % offset` などの除算回路で CBMC がメモリ不足になるため、
    /// offset ごとに具体値のハーネスを作る (dst, len, k は記号値)。
    fn check_copy_match(offset: usize) {
        let dst: usize = kani::any();
        let len: usize = kani::any();
        kani::assume(dst <= MAX_POS && len >= 1 && len <= MAX_LEN);
        kani::assume(offset <= dst);

        let mut buf = DST;
        copy_match(&mut buf[..dst + len + SLACK], dst, offset, len);

        let k: usize = kani::any();
        kani::assume(k < N);
        if k < dst || k >= dst + len + OVERRUN {
            assert!(buf[k] == DST[k]);
        } else if k < dst + len {
            assert!(buf[k] == DST[dst - offset + (k - dst) % offset]);
        }
    }

    macro_rules! copy_match_proofs {
        ($($name:ident = $offset:expr,)*) => {$(
            #[kani::proof]
            #[kani::unwind(17)]
            fn $name() {
                check_copy_match($offset);
            }
        )*};
    }

    copy_match_proofs! {
        copy_match_offset_01 = 1, copy_match_offset_02 = 2, copy_match_offset_03 = 3,
        copy_match_offset_04 = 4, copy_match_offset_05 = 5, copy_match_offset_06 = 6,
        copy_match_offset_07 = 7, copy_match_offset_08 = 8, copy_match_offset_09 = 9,
        copy_match_offset_10 = 10, copy_match_offset_11 = 11, copy_match_offset_12 = 12,
        copy_match_offset_13 = 13, copy_match_offset_14 = 14, copy_match_offset_15 = 15,
        copy_match_offset_16 = 16, copy_match_offset_17 = 17, copy_match_offset_20 = 20,
        copy_match_offset_24 = 24,
    }

    /// copy_literals は要求範囲を正しく写し、書き込み先の `d` より前と
    /// `d + len + 15` 以降を変えない。読み出し側はちょうど `s + len + 15` の
    /// スライスを渡しても範囲外アクセスしない (読み出しの余白も 15 バイトで足りる)
    #[kani::proof]
    #[kani::unwind(17)]
    fn copy_literals_copies_with_15_bytes_slack() {
        let s: usize = kani::any();
        let d: usize = kani::any();
        let len: usize = kani::any();
        kani::assume(s <= MAX_POS && d <= MAX_POS && len >= 1 && len <= MAX_LEN);

        let mut dst = DST;
        copy_literals(&mut dst[..d + len + SLACK], d, &SRC[..s + len + OVERRUN], s, len);

        let k: usize = kani::any();
        kani::assume(k < N);
        if k < d || k >= d + len + OVERRUN {
            assert!(dst[k] == DST[k]);
        } else if k < d + len {
            assert!(dst[k] == SRC[s + (k - d)]);
        }
    }
}
