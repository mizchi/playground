//! 学習した TTL と頻度の門番で動くキャッシュ (本番で使える形の試作)。依存ゼロ。
//!
//! `bench/` の実験では、特徴量 (参照回数・前回からの間隔) を全キーの正確な履歴から作っていた。
//! ここでは、どちらもメモリの上限が決まった近似にする:
//!
//! - 参照回数: moka と同じ 4 段 × 4 ビットの Count-Min Sketch (上限 15、一定回数ごとに全員を半分に)
//! - 前回のアクセス時刻: 最近見たキーだけを持つ、大きさの決まった「ゴースト」表
//!
//! 学習も同じ近似の特徴量で行う (`examples/replay.rs dump` が書き出す)。学習と本番で特徴量を変えないため。
//!
//! 時間の単位は、このキャッシュへのアクセスの回数 (論理時計)。TTL もその単位で数える。

use std::collections::{BTreeMap, HashMap, VecDeque};

// ------------------------------------------------------------------ 参照回数 (Count-Min Sketch)
pub struct Sketch {
    table: Vec<u16>,
    width: usize,
    events: u64,
    sample: u64, // この回数を数えるたびに全員を半分にする。0 なら半分にしない
    max: u16,
}

impl Sketch {
    /// 門番用 (moka と同じ設定): 上限 15、半分にする間隔は 10 × 件数。est_entries はキャッシュに入る件数の見積もり。
    /// (moka は 4 ビットで持つ。ここでは特徴量用と同じ 16 ビットの表を使うので、メモリは moka の 4 倍)
    pub fn new(est_entries: u64) -> Self {
        Self::with(est_entries, 15, 10)
    }

    /// 特徴量用: 上限 65535、半分にする間隔は aging_mult × 件数 (0 なら半分にしない)。
    /// 上限 15 や 255 だと、数千回参照される最も人気のあるものと、そこそこ人気のものの区別がつかず、TTL の精度が落ちた (README)
    /// width_mult は幅を門番用の何倍にするか。特徴量はキャッシュに入らないキーも区別する必要があり、
    /// 門番用 (件数の見積もりに合わせた幅) のままだと衝突が多すぎた (README)
    pub fn for_features(est_entries: u64, aging_mult: u64, width_mult: u64) -> Self {
        Self::with_width(est_entries, u16::MAX, aging_mult, width_mult)
    }

    fn with(est_entries: u64, max: u16, aging_mult: u64) -> Self {
        Self::with_width(est_entries, max, aging_mult, 1)
    }

    fn with_width(est_entries: u64, max: u16, aging_mult: u64, width_mult: u64) -> Self {
        let width = (est_entries.max(16).next_power_of_two() * 4 * width_mult.max(1).next_power_of_two()) as usize;
        Sketch { table: vec![0; 4 * width], width, events: 0, sample: aging_mult * est_entries.max(16), max }
    }
    fn slot(&self, key: u64, row: usize) -> usize {
        const SEEDS: [u64; 4] = [0x97cb_3127, 0xb7e1_5162, 0x8ebc_6af0, 0x2b7e_1516];
        row * self.width + (mix(key ^ SEEDS[row]) as usize & (self.width - 1))
    }
    pub fn increment(&mut self, key: u64) {
        let mut added = false;
        for r in 0..4 {
            let j = self.slot(key, r);
            if self.table[j] < self.max {
                self.table[j] += 1;
                added = true;
            }
        }
        if added {
            self.events += 1;
            if self.sample > 0 && self.events >= self.sample {
                self.table.iter_mut().for_each(|v| *v >>= 1);
                self.events /= 2;
            }
        }
    }
    pub fn frequency(&self, key: u64) -> u32 {
        (0..4).map(|r| self.table[self.slot(key, r)] as u32).min().unwrap()
    }
    pub fn bytes(&self) -> usize {
        self.table.len() * 2
    }
}

fn mix(mut z: u64) -> u64 {
    z = z.wrapping_add(0x9e37_79b9_7f4a_7c15);
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^ (z >> 31)
}

// ------------------------------------------------------------------ 前回のアクセス時刻 (ゴースト表)
/// 最近見たキーの「前回のアクセス時刻」だけを持つ。cap 個を超えたら古いものから忘れる
pub struct Ghost {
    last: HashMap<u64, u64>,
    queue: VecDeque<(u64, u64)>, // (キー, 記録した時刻)。同じキーが何度も入るので、古い記録は読み飛ばす
    cap: usize,
}

impl Ghost {
    pub fn new(cap: usize) -> Self {
        Ghost { last: HashMap::with_capacity(cap), queue: VecDeque::with_capacity(cap), cap }
    }
    /// アクセスを記録し、前回のアクセス時刻を返す (覚えていなければ None)
    pub fn record(&mut self, key: u64, now: u64) -> Option<u64> {
        let prev = self.last.insert(key, now);
        self.queue.push_back((key, now));
        while self.last.len() > self.cap || self.queue.len() > 4 * self.cap {
            let (k, t) = self.queue.pop_front().unwrap();
            if self.last.get(&k) == Some(&t) {
                self.last.remove(&k);
            }
        }
        prev
    }
    pub fn len(&self) -> usize {
        self.last.len()
    }
    pub fn is_empty(&self) -> bool {
        self.last.is_empty()
    }
}

// ------------------------------------------------------------------ 特徴量
pub const D: usize = 11;
/// リクエストの時点で分かる付加情報 (種別の one-hot 4 つと、クライアントの one-hot 3 つ)。無ければ 0 のまま
pub const META: usize = 7;
pub type Meta = [f32; META];

/// 合成トレースの実験と同じ 11 次元の並び: 付加情報 7 列、サイズ、参照回数、見たことがあるか、前回からの間隔。
/// count はスケッチの推定値 (今回のアクセスを含まない)、prev はゴーストが覚えていた前回の時刻
pub fn features(size: u32, count: u32, prev: Option<u64>, now: u64, meta: &Meta) -> [f32; D] {
    let mut x = [0f32; D];
    x[..META].copy_from_slice(meta);
    x[7] = (size.max(1) as f32).log2() / 24.0;
    x[8] = (count as f32).ln_1p() / 6.0;
    if let Some(p) = prev {
        x[9] = 1.0;
        x[10] = ((now - p) as f32).ln_1p() / 14.0;
    }
    x
}

// ------------------------------------------------------------------ TTL モデル (MLP の推論だけ)
/// templates の共通 JSON ({"sizes","W","b"}) を読む。出力 (sigmoid の前) が log TTL
pub struct TtlModel {
    sizes: Vec<usize>,
    w: Vec<Vec<f32>>,
    b: Vec<Vec<f32>>,
}

impl TtlModel {
    pub fn from_json(s: &str) -> Result<Self, String> {
        fn section<'a>(s: &'a str, key: &str) -> Result<&'a str, String> {
            let start = s.find(&format!("\"{key}\"")).ok_or(format!("missing {key}"))?;
            let rest = &s[start..];
            let open = rest.find('[').ok_or("no [")?;
            let mut depth = 0;
            for (i, c) in rest[open..].char_indices() {
                match c {
                    '[' => depth += 1,
                    ']' => {
                        depth -= 1;
                        if depth == 0 {
                            return Ok(&rest[open..open + i + 1]);
                        }
                    }
                    _ => {}
                }
            }
            Err(format!("unclosed {key}"))
        }
        fn numbers(s: &str) -> Result<Vec<f32>, String> {
            s.split(|c: char| c == ',' || c == '[' || c == ']' || c.is_whitespace())
                .filter(|t| !t.is_empty())
                .map(|t| t.parse::<f32>().map_err(|e| format!("{t}: {e}")))
                .collect()
        }
        fn rows(s: &str) -> Result<Vec<Vec<f32>>, String> {
            s[1..s.len() - 1].split(']').map(|p| p.trim_start_matches(',').trim()).filter(|p| !p.is_empty()).map(numbers).collect()
        }
        let sizes: Vec<usize> = numbers(section(s, "sizes")?)?.iter().map(|&v| v as usize).collect();
        let (w, b) = (rows(section(s, "W")?)?, rows(section(s, "b")?)?);
        for l in 0..sizes.len() - 1 {
            if w[l].len() != sizes[l] * sizes[l + 1] || b[l].len() != sizes[l + 1] {
                return Err(format!("layer {l}: shape mismatch"));
            }
        }
        Ok(TtlModel { sizes, w, b })
    }

    /// TTL (アクセス回数の単位)
    pub fn ttl(&self, x: &[f32; D]) -> f64 {
        let mut a: Vec<f32> = x.to_vec();
        let layers = self.w.len();
        for l in 0..layers {
            let (nin, nout) = (self.sizes[l], self.sizes[l + 1]);
            a = (0..nout)
                .map(|o| {
                    let z = self.b[l][o] + self.w[l][o * nin..(o + 1) * nin].iter().zip(&a).map(|(w, v)| w * v).sum::<f32>();
                    if l < layers - 1 { z.max(0.0) } else { z }
                })
                .collect();
        }
        (a[0] as f64).exp()
    }
}

// ------------------------------------------------------------------ キャッシュ本体
struct Entry<V> {
    value: V,
    size: u32,
    expiry: u64,
}

pub struct Stats {
    pub sketch_bytes: usize,
    pub ghost_keys: usize,
    pub entries: usize,
    pub used: u64,
}

/// 学習した TTL で期限を決め、期限の早いものから追い出すキャッシュ。
/// 入れるときは、追い出す候補 (期限切れでないもの) の参照回数の合計より、新しいものの参照回数が多いときだけ入れる。
pub struct TtlCache<V> {
    model: TtlModel,
    sketch: Sketch,      // 門番用 (moka と同じ)
    feat_sketch: Sketch, // 特徴量「参照回数」用 (上限 255)
    ghost: Ghost,
    map: HashMap<u64, Entry<V>>,
    order: BTreeMap<(u64, u64), ()>, // (期限, キー)
    cap: u64,
    used: u64,
    now: u64,
    last_miss: Option<(u64, u32, Option<u64>, u32, Meta)>, // 直前に外れたキーの (キー, 参照回数, 前回の時刻, 門番用の参照回数, 付加情報)
    ttl_trace: Option<Vec<f32>>,                // 検証用: モデルの代わりに、時刻ごとの TTL を外から与える
}

impl<V> TtlCache<V> {
    /// cap はバイト数、est_entries はキャッシュに入る件数の見積もり、ghost_keys はゴースト表の大きさ、
    /// aging_mult は特徴量用スケッチを半分にする間隔 (件数の何倍か、0 なら半分にしない)。学習時と同じ値にする
    pub fn new(model: TtlModel, cap: u64, est_entries: u64, ghost_keys: usize, aging_mult: u64, width_mult: u64) -> Self {
        TtlCache {
            model,
            sketch: Sketch::new(est_entries),
            feat_sketch: Sketch::for_features(est_entries, aging_mult, width_mult),
            ghost: Ghost::new(ghost_keys),
            map: HashMap::new(),
            order: BTreeMap::new(),
            cap,
            used: 0,
            now: 0,
            last_miss: None,
            ttl_trace: None,
        }
    }

    /// 検証用: モデルの代わりに、アクセスごとの TTL (bench の sim が使うもの) をそのまま使う。
    /// キャッシュの動き (期限・追い出し・門番) が bench の sim と同じかを確かめるため
    #[doc(hidden)]
    pub fn set_ttl_trace(&mut self, ttl: Vec<f32>) {
        self.ttl_trace = Some(ttl);
    }

    fn ttl_for(&self, size: u32, count: u32, prev: Option<u64>, meta: &Meta) -> f64 {
        match &self.ttl_trace {
            Some(t) => t[(self.now - 1) as usize] as f64,
            None => self.model.ttl(&features(size, count, prev, self.now, meta)),
        }
    }

    /// 1 回のアクセス。当たれば期限を延ばして値を返す。外れたら、続けて insert を呼べる。
    /// meta はリクエストの時点で分かる付加情報 (種別・クライアントなど)。学習時と同じ並びで渡す
    pub fn get(&mut self, key: u64, meta: &Meta) -> Option<&V> {
        self.now += 1;
        let count = self.feat_sketch.frequency(key);
        let f_gate = self.sketch.frequency(key);
        let prev = self.ghost.record(key, self.now);
        self.sketch.increment(key);
        self.feat_sketch.increment(key);
        let now = self.now;
        let live = matches!(self.map.get(&key), Some(e) if e.expiry >= now);
        if live {
            let size = self.map[&key].size;
            let ttl = self.ttl_for(size, count, prev, meta);
            let e = self.map.get_mut(&key).unwrap();
            self.order.remove(&(e.expiry, key));
            e.expiry = now + ttl.min(1e15) as u64;
            self.order.insert((e.expiry, key), ());
            self.last_miss = None;
            return Some(&self.map[&key].value);
        }
        if let Some(e) = self.map.remove(&key) {
            self.order.remove(&(e.expiry, key));
            self.used -= e.size as u64;
        }
        self.last_miss = Some((key, count, prev, f_gate, *meta));
        None
    }

    /// 直前の get で外れたキーを入れる。入れたら true
    pub fn insert(&mut self, key: u64, value: V, size: u32) -> bool {
        let (count, prev, f_gate, meta) = match self.last_miss.take() {
            Some((k, c, p, f, m)) if k == key => (c, p, f, m),
            _ => {
                // get を経ずに入れるときは、ここでアクセスを 1 回と数える
                self.now += 1;
                let c = self.feat_sketch.frequency(key);
                let f = self.sketch.frequency(key);
                let p = self.ghost.record(key, self.now);
                self.sketch.increment(key);
                self.feat_sketch.increment(key);
                (c, p, f, [0.0; META])
            }
        };
        let ttl = self.ttl_for(size, count, prev, &meta);
        if ttl < 1.0 || size as u64 > self.cap {
            return false;
        }
        let need = (self.used + size as u64).saturating_sub(self.cap);
        if need > 0 {
            // 門番: 追い出す候補の参照回数の合計と比べる (期限切れの候補は数えない)
            let f_new = f_gate + 1;
            let (mut freed, mut sum) = (0u64, 0u32);
            for &(exp, vk) in self.order.keys() {
                if freed >= need {
                    break;
                }
                freed += self.map[&vk].size as u64;
                if exp >= self.now {
                    sum += self.sketch.frequency(vk);
                    if sum >= f_new {
                        return false;
                    }
                }
            }
            while self.used + size as u64 > self.cap {
                let (&(exp, vk), _) = self.order.iter().next().unwrap();
                self.order.remove(&(exp, vk));
                self.used -= self.map.remove(&vk).unwrap().size as u64;
            }
        }
        let expiry = self.now + ttl.min(1e15) as u64;
        self.map.insert(key, Entry { value, size, expiry });
        self.order.insert((expiry, key), ());
        self.used += size as u64;
        true
    }

    pub fn stats(&self) -> Stats {
        Stats { sketch_bytes: self.sketch.bytes() + self.feat_sketch.bytes(), ghost_keys: self.ghost.len(), entries: self.map.len(), used: self.used }
    }
}

/// 学習用: トレースを再生して、本番と同じ近似の特徴量を書き出す
/// meta は行ごとの付加情報 (無ければ空のスライスで、0 として扱う)
pub fn replay_features(ids: &[u32], sizes: &[u32], meta: &[Meta], est_entries: u64, ghost_keys: usize, aging_mult: u64, width_mult: u64) -> Vec<f32> {
    let mut sketch = Sketch::for_features(est_entries, aging_mult, width_mult);
    let mut ghost = Ghost::new(ghost_keys);
    let mut out = Vec::with_capacity(ids.len() * D);
    for (t, (&id, &size)) in ids.iter().zip(sizes).enumerate() {
        let now = t as u64 + 1;
        let key = id as u64;
        let count = sketch.frequency(key);
        let prev = ghost.record(key, now);
        sketch.increment(key);
        let m = meta.get(t).copied().unwrap_or([0.0; META]);
        out.extend_from_slice(&features(size, count, prev, now, &m));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sketch_counts_and_ages() {
        let mut s = Sketch::new(16);
        for _ in 0..5 {
            s.increment(42);
        }
        assert_eq!(s.frequency(42), 5);
        for _ in 0..20 {
            s.increment(7);
        }
        assert_eq!(s.frequency(7), 15); // 上限 15
    }

    #[test]
    fn ghost_forgets_oldest() {
        let mut g = Ghost::new(2);
        assert_eq!(g.record(1, 1), None);
        g.record(2, 2);
        g.record(3, 3);
        assert_eq!(g.record(1, 4), None); // 1 は忘れられた
        assert_eq!(g.record(3, 5), Some(3));
        assert!(g.len() <= 2);
    }

    #[test]
    fn cache_hits_after_insert() {
        let model = TtlModel::from_json(r#"{"sizes":[11,1],"W":[[0,0,0,0,0,0,0,0,0,0,0]],"b":[[6.0]]}"#).unwrap();
        let mut c: TtlCache<&str> = TtlCache::new(model, 1000, 10, 100, 0, 1);
        assert!(c.get(1, &[0.0; META]).is_none());
        assert!(c.insert(1, "a", 100));
        assert_eq!(c.get(1, &[0.0; META]), Some(&"a"));
    }
}
