//! criterion によるファイル別の圧縮・復号ベンチ。
//! base / simd の比較は `--save-baseline base` → `--baseline base` で行う。
use criterion::{Criterion, Throughput, criterion_group, criterion_main};
use std::time::Duration;

const FILES: [&str; 6] = ["dickens", "xml", "ooffice", "nci", "mozilla", "samba"];

fn corpus(name: &str) -> Vec<u8> {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../corpus/");
    std::fs::read(format!("{dir}{name}")).expect("run scripts/setup.sh first")
}

fn bench(c: &mut Criterion) {
    let mut g = c.benchmark_group("compress");
    g.sample_size(10).measurement_time(Duration::from_secs(4)).warm_up_time(Duration::from_secs(1));
    for f in FILES {
        let data = corpus(f);
        g.throughput(Throughput::Bytes(data.len() as u64));
        g.bench_function(f, |b| b.iter(|| shiguredo_zstd::encoder::encode(&data).unwrap()));
    }
    g.finish();
    let mut g = c.benchmark_group("decompress");
    g.sample_size(10).measurement_time(Duration::from_secs(4)).warm_up_time(Duration::from_secs(1));
    for f in FILES {
        let frame = corpus(&format!("{f}.zst"));
        let raw = corpus(f).len();
        g.throughput(Throughput::Bytes(raw as u64));
        g.bench_function(f, |b| b.iter(|| shiguredo_zstd::decoder::decode(&frame).unwrap()));
    }
    g.finish();
}

criterion_group!(benches, bench);
criterion_main!(benches);
