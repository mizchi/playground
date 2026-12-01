// Horizontal coordinates inside the landform functions are kilometres.
const clamp = t => Math.max(0, Math.min(1, t));
function smooth(a, b, x) {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}
function mix(a, b, t) { return a + (b - a) * t; }
function paint(a, b, t) {
  t = clamp(t);
  return (Math.round(mix(a >> 16, b >> 16, t)) << 16) |
    (Math.round(mix((a >> 8) & 255, (b >> 8) & 255, t)) << 8) |
    Math.round(mix(a & 255, b & 255, t));
}

/** @type {import("./contracts").FieldFactory} */
export function createField(preset, seed) {
  function hash(i, j) {
    let n = Math.imul(i, 0x1f1f1f1f) ^ Math.imul(j, 0x5bd1e995) ^ (seed | 0);
    n = Math.imul(n ^ (n >>> 16), 0x21f0aaad);
    n = Math.imul(n ^ (n >>> 15), 0x735a2d97);
    return ((n ^ (n >>> 15)) >>> 0) / 4294967296;
  }
  function noise(x, z) {
    const i = Math.floor(x), j = Math.floor(z);
    let u = x - i, v = z - j;
    u *= u * (3 - 2 * u);
    v *= v * (3 - 2 * v);
    return mix(mix(hash(i, j), hash(i + 1, j), u),
      mix(hash(i, j + 1), hash(i + 1, j + 1), u), v) * 2 - 1;
  }
  const phase = hash(12, 81) * Math.PI * 2;
  const grain = (x, z) => noise(x * 2.8 + 17, z * 2.8 - 9);
  if (preset === 'alpine') {
    function height(x, z) {
      x *= .001; z *= .001;
      const broad = noise(x * .083 + 4, z * .083 + 11);
      const u = x + .27 * z + 1.9 * broad;
      const v = z - .36 * x + 1.5 * noise(x * .16, z * .16 + 7);
      const fold = noise(u * .26 + 9, v * .115 + 6);
      const spur = noise(u * .22 + v * .14 + 5, v * .34 - u * .15);
      const ridge = 1 - smooth(0, .83, Math.abs(fold));
      const rib = 1 - Math.abs(spur);
      const texture = noise(x * .64 + 7, z * .64 + 8);
      // Facets intersect at an off-centre horn, then descend into three separate cirques.
      const east = x + 1.5 + .28 * texture, north = z + 1.9;
      const face = Math.max(.38 * east + .81 * north, -.82 * east + .24 * north,
        .37 * east - .76 * north, .73 * east - .17 * north);
      const horn = Math.max(0, 1 - face / 2.3);
      const summit = Math.max(2050 * horn * horn,
        (420 + 1250 * ridge) * (.38 + .68 * rib) * (1 + .34 * broad));
      return 350 + 280 * broad + 670 * rib * rib + summit +
        350 * ridge * rib + 175 * texture + 42 * grain(x, z);
    }
    function color(x, z, h, slope) {
      const fleck = grain(x * .001, z * .001);
      const meadow = paint(0x536347, 0x9b9b72, smooth(320, 1600, h + fleck * 130));
      const rock = paint(0x5e6263, 0xa19b90, .5 + fleck * .36);
      const stone = paint(meadow, rock, Math.max(smooth(.25, .85, slope), smooth(1350, 1900, h)));
      return paint(stone, 0xf0f5f5, smooth(1720, 2260, h - slope * 340 + fleck * 145));
    }
    return {height, color};
  }
  if (preset === 'canyon') {
    function height(x, z) {
      x *= .001; z *= .001;
      const bend = 1.7 * Math.sin(z * .42 + phase + 1.6 * noise(z * .17, 12))
        + 3.4 * noise(z * .26 + 7, 5) + 4.6 * noise(z * .080 + 3, 8);
      const broad = noise(x * .09 + 14, z * .09 + 3);
      const span = x - .22 * z - bend + 2.1 * broad;
      const main = Math.abs(Math.sin(span * .115)) / .115;
      const branch = Math.abs(Math.sin((z + .54 * x + 2.8 * broad + 1.9 * noise(x * .27, z * .21)) * .235)) / .235;
      const distance = Math.min(main, branch * 1.55 + .38 + .14 * main);
      const talus = distance * (1 + .32 * broad) + .08 * noise(x, z);
      const shelf = smooth(.15, 2.45, talus);
      const wall = .64 * shelf + .22 * smooth(.57, .85, talus)
        + .14 * smooth(1.44, 1.71, talus);
      return 100 + 18 * broad + wall * (960 + 290 * broad) +
        smooth(1.8, 4.6, distance) * (160 + 125 * noise(x * .44, z * .44)) +
        shelf * 34 * grain(x, z);
    }
    function color(x, z, h, slope) {
      const n = grain(x * .001, z * .001);
      const bed = h + 26 * Math.sin(x * .00028 + z * .00017 + phase) + n * 9;
      const band = Math.sin(bed * .009) + .30 * Math.sin(bed * .019);
      const strata = paint(0xac694a, 0xd89c73, .48 + .32 * band);
      const ledge = paint(strata, 0xe5bd85, smooth(.85, 1.37, band) * .8);
      return paint(ledge, 0xb29a70, (1 - smooth(.06, .43, slope)) * (.48 + .13 * n));
    }
    return {height, color};
  }
  if (preset !== 'volcanic') throw new RangeError('Unknown terrain preset ' + preset);
  function height(x, z) {
    x *= .001; z *= .001;
    const cell = 32, i = Math.round(x / cell), j = Math.round(z / cell);
    const home = i === 0 && j === 0;
    const dx = x - i * cell - (home ? 0 : (hash(i + 33, j) - .5) * 6);
    const dz = z - j * cell - (home ? 0 : (hash(i, j + 51) - .5) * 6);
    const radius = home ? 11 : 4.4 + hash(i - 17, j + 35) * 6.6;
    const rough = noise(x * .34 + 8, z * .34 + 5);
    const r = Math.hypot(dx * .91 + dz * .16, dz * 1.09) / radius;
    const angle = Math.atan2(dz, dx);
    const coast = .15 * Math.sin(3 * angle + phase) + .09 * Math.sin(5 * angle - .5)
      + .12 * noise(x * .19, z * .19);
    const radial = r * (1 + coast);
    const cone = Math.max(0, 1 - radial);
    const rim = .23 + .044 * Math.sin(angle * 3 + phase);
    const caldera = smooth(rim - .12, rim, radial);
    const breach = smooth(.48, .97, Math.cos(angle - .85));
    const gullies = Math.abs(Math.sin(7 * angle + 1.25 * rough + 3 * r));
    const peak = home ? 4050 : 1600 + hash(i + 22, j - 14) * 2150;
    const relief = cone * cone * (peak * mix(.21, 1, caldera) *
      (1 - .64 * breach * smooth(.06, .18, radial) * (1 - smooth(.30, .72, radial)))
      - 260 * gullies * smooth(.18, .38, radial) + 82 * rough);
    // Compact volcanic centres give the principal island a young flank vent and offshore islets.
    let vents = 0;
    if (Math.abs(x) < 16 && Math.abs(z) < 16) {
      const vent = (cx, cz, width, scale) => {
        const d = Math.hypot(x - cx, z - cz) / width;
        return scale * Math.max(0, 1 - d * (1 + .14 * rough)) ** 2;
      };
      vents = vent(4.5, 2.2, 3, 790) + vent(-8.1, 5.8, 3.5, 930) +
        vent(-9.7, 5.2, 2.7, 670) + vent(7.4, -6.8, 3.6, 950);
    }
    const edge = Math.max(Math.abs(x - i * cell), Math.abs(z - j * cell));
    const interior = 1 - smooth(13, 16, edge);
    return -280 + interior * (140 * (1 - smooth(.7, 1, r)) + relief) + vents +
      42 * noise(x * .31 + 21, z * .31 + 31);
  }
  function color(x, z, h, slope) {
    const n = grain(x * .001, z * .001);
    const shore = paint(0x456c66, 0xc6aa7c, smooth(-28, 18, h));
    const basalt = paint(0x413d41, 0x826e60, .5 + n * .43);
    const brush = paint(0x485a43, basalt, Math.max(smooth(.20, .8, slope), smooth(320, 900, h)));
    return paint(paint(shore, brush, smooth(14, 85, h + n * 14)), 0x9d7260,
      smooth(1220, 2080, h + n * 170) * .72);
  }
  return {height, color};
}
