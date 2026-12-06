//! トレースを再生する道具。
//!
//!   cargo run --release --example replay -- dump <データ> [ゴースト倍率]
//!       本番と同じ近似の特徴量を <データ>/cache_X_bounded.f32 に書く (学習用)
//!   cargo run --release --example replay -- eval <データ> <TTL の重み.json> [ゴースト倍率]
//!       TtlCache と moka を同じトレースで動かし、ヒット率・1 リクエストの時間・メモリを比べる
//!
//! <データ> は bench/data の形式 (cache_id.u32・cache_size.u32・cache.json)。評価は後半 70%。
//! ゴースト倍率は、ゴースト表に覚えるキーの数を「キャッシュに入る件数の見積もり」の何倍にするか (既定 16)。
use std::fs;
use std::time::Instant;
use ttlcache::{replay_features, Meta, TtlCache, TtlModel, META};

fn read_u32(path: &str) -> Vec<u32> {
    fs::read(path).unwrap().chunks_exact(4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect()
}

fn field(meta: &str, key: &str) -> f64 {
    meta.split(&format!("\"{key}\":")).nth(1).unwrap().split([',', '}']).next().unwrap().trim().parse().unwrap()
}

struct Trace {
    meta: Vec<Meta>, // 付加情報 (cache_X.f32 の先頭 7 列。実トレースでは 0)
    ids: Vec<u32>,
    sizes: Vec<u32>,
    cap: u64,
    est: u64,
}

fn load(dir: &str) -> Trace {
    let ids = read_u32(&format!("{dir}/cache_id.u32"));
    let sizes = read_u32(&format!("{dir}/cache_size.u32"));
    let meta = fs::read_to_string(format!("{dir}/cache.json")).unwrap();
    let cap = field(&meta, "capacity") as u64;
    let mean = sizes.iter().map(|&s| s as u64).sum::<u64>() / sizes.len() as u64;
    // 付加情報は、リクエストの時点で分かる値として cache_X.f32 の先頭 7 列から取る。NO_META=1 なら使わない
    let meta: Vec<Meta> = if std::env::var("NO_META").is_ok() {
        vec![]
    } else {
        fs::read(format!("{dir}/cache_X.f32"))
            .unwrap()
            .chunks_exact(4 * 11)
            .map(|r| {
                let mut m = [0f32; META];
                for (i, b) in r.chunks_exact(4).take(META).enumerate() {
                    m[i] = f32::from_le_bytes([b[0], b[1], b[2], b[3]]);
                }
                m
            })
            .collect()
    };
    Trace { est: (cap / mean.max(1)).max(16), meta, ids, sizes, cap }
}

/// (OHR, BHR, 1 リクエストあたりの ns)。評価は後半 70%、時間は全体
fn run(t: &Trace, mut step: impl FnMut(u64, u32, &Meta) -> bool) -> (f64, f64, f64) {
    let zero = [0f32; META];
    let start = t.ids.len() * 3 / 10;
    let (mut h, mut n, mut hb, mut b) = (0u64, 0u64, 0u64, 0u64);
    let t0 = Instant::now();
    for (i, (&id, &size)) in t.ids.iter().zip(&t.sizes).enumerate() {
        let hit = step(id as u64, size, t.meta.get(i).unwrap_or(&zero));
        if i >= start {
            n += 1;
            b += size as u64;
            if hit {
                h += 1;
                hb += size as u64;
            }
        }
    }
    let ns = t0.elapsed().as_nanos() as f64 / t.ids.len() as f64;
    (h as f64 / n as f64, hb as f64 / b as f64, ns)
}

/// 特徴量用スケッチを半分にする間隔 (件数の何倍か)。環境変数 FEAT_AGING、既定 0 (半分にしない)
fn aging() -> u64 {
    std::env::var("FEAT_AGING").ok().and_then(|v| v.parse().ok()).unwrap_or(0)
}

/// 特徴量用スケッチの幅を、門番用の何倍にするか。環境変数 FEAT_WIDTH、既定 16
fn width() -> u64 {
    std::env::var("FEAT_WIDTH").ok().and_then(|v| v.parse().ok()).unwrap_or(16)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (mode, dir) = (args[0].as_str(), args[1].as_str());
    let t = load(dir);
    match mode {
        "dump" => {
            let mult: usize = args.get(2).and_then(|v| v.parse().ok()).unwrap_or(16);
            let x = replay_features(&t.ids, &t.sizes, &t.meta, t.est, mult * t.est as usize, aging(), width());
            fs::write(format!("{dir}/cache_X_bounded.f32"), x.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>()).unwrap();
            println!("wrote cache_X_bounded.f32 (est entries {}, ghost keys {})", t.est, mult * t.est as usize);
        }
        "eval" => {
            let model_path = &args[2];
            let mult: usize = args.get(3).and_then(|v| v.parse().ok()).unwrap_or(16);
            let model = TtlModel::from_json(&fs::read_to_string(model_path).unwrap()).unwrap();
            let mut c: TtlCache<()> = TtlCache::new(model, t.cap, t.est, mult * t.est as usize, aging(), width());
            // TTL_TRACE=<bench の ttl/*.f32> なら、モデルの代わりにその TTL を使う (キャッシュの動きの検証)
            if let Ok(p) = std::env::var("TTL_TRACE") {
                let b = fs::read(&p).unwrap();
                c.set_ttl_trace(b.chunks_exact(4).map(|x| f32::from_le_bytes([x[0], x[1], x[2], x[3]])).collect());
            }
            let (ohr, bhr, ns) = run(&t, |k, s, m| {
                if c.get(k, m).is_some() {
                    return true;
                }
                c.insert(k, (), s);
                false
            });
            let st = c.stats();
            println!("ttlcache  OHR {:.2}%  BHR {:.2}%  {ns:.0} ns/req  sketch {} KB, ghost {} keys, entries {}",
                ohr * 100.0, bhr * 100.0, st.sketch_bytes / 1024, st.ghost_keys, st.entries);

            // moka: ヒット率の比較では毎回の保守 (run_pending_tasks) を呼ぶ。速さは呼ばない普段の使い方でも測る
            for (label, sync_each) in [("moka (maintenance each op)", true), ("moka (default)", false)] {
                let m: moka::sync::Cache<u64, u32> = moka::sync::Cache::builder().max_capacity(t.cap).weigher(|_k, v: &u32| *v).build();
                let (ohr, bhr, ns) = run(&t, |k, s, _| {
                    let hit = m.get(&k).is_some();
                    if !hit {
                        m.insert(k, s);
                    }
                    if sync_each {
                        m.run_pending_tasks();
                    }
                    hit
                });
                println!("{label:<27} OHR {:.2}%  BHR {:.2}%  {ns:.0} ns/req", ohr * 100.0, bhr * 100.0);
            }
        }
        _ => eprintln!("usage: replay dump|eval <data> ..."),
    }
}
