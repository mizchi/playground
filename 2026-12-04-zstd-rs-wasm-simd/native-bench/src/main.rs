//! hyperfine / valgrind 用の CLI。
//!
//! zbench compress <iters> <file>...   : ファイルごとに圧縮を iters 回
//! zbench decompress <iters> <file>... : .zst を iters 回復号
//! zbench verify <file>...             : 圧縮→復号の往復と出力サイズを表示
use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mode = args.get(1).map(String::as_str).unwrap_or("");
    match mode {
        "compress" | "decompress" => {
            let iters: usize = args[2].parse().expect("iters");
            let files: Vec<Vec<u8>> = args[3..].iter().map(|p| std::fs::read(p).expect("read")).collect();
            let mut total_in = 0usize;
            let mut total_out = 0usize;
            let start = Instant::now();
            for _ in 0..iters {
                for data in &files {
                    let out = if mode == "compress" {
                        shiguredo_zstd::encoder::encode(data).expect("encode")
                    } else {
                        shiguredo_zstd::decoder::decode(data).expect("decode")
                    };
                    total_in += data.len();
                    total_out += out.len();
                }
            }
            let secs = start.elapsed().as_secs_f64();
            let raw = if mode == "compress" { total_in } else { total_out };
            eprintln!(
                "{mode}: {:.1} MiB/s (raw {} bytes, other {} bytes, {:.3}s)",
                raw as f64 / secs / 1048576.0,
                raw,
                if mode == "compress" { total_out } else { total_in },
                secs
            );
        }
        "verify" => {
            let mut total_in = 0usize;
            let mut total_out = 0usize;
            for p in &args[2..] {
                let data = std::fs::read(p).expect("read");
                let c = shiguredo_zstd::encoder::encode(&data).expect("encode");
                let d = shiguredo_zstd::decoder::decode(&c).expect("decode");
                assert_eq!(d, data, "roundtrip mismatch: {p}");
                println!("{p}: {} -> {}", data.len(), c.len());
                total_in += data.len();
                total_out += c.len();
            }
            println!("total: {total_in} -> {total_out} (ratio {:.6})", total_out as f64 / total_in as f64);
        }
        _ => {
            eprintln!("usage: zbench compress|decompress <iters> <file>... | verify <file>...");
            std::process::exit(2);
        }
    }
}
