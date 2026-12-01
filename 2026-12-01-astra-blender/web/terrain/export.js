import { buildTile, selectTiles, WORLD_SIZE } from './mesh.js';

const HALF_WORLD = WORLD_SIZE / 2;
const HALF_PATCH = 2_000;
const CELLS = 128;
const ROW = CELLS + 1;
const STEP = (2 * HALF_PATCH) / CELLS;

function patchCenter(value) {
  return Math.max(-HALF_WORLD + HALF_PATCH, Math.min(HALF_WORLD - HALF_PATCH, value));
}

const channel = Array.from({ length: 256 }, (_, i) => (i / 255).toFixed(6));

function linearToChannel(value) {
  const srgb = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
  return channel[Math.round(srgb * 255)];
}

/** @param {import('./contracts').Field} field */
export function makeWorldOBJ(field, x, z) {
  const ax = Math.round(x / 250) * 250;
  const az = Math.round(z / 250) * 250;
  const vertices = [
    '# world_lod',
    '# Terrain in metres; absolute X/Z, Y up, +Z south, sea level Y=0',
    `# focus_xz_m ${x} ${z}`,
    `# lod_anchor_xz_m ${ax} ${az}`,
    'o World_Terrain',
  ];
  const faces = ['s 1'];
  const welded = new Map();
  for (const tile of selectTiles(ax, az)) {
    const { positions, colors, indices } = buildTile(tile, field);
    const local = new Uint32Array(positions.length / 3);
    function vertex(i) {
      if (local[i]) return local[i];
      const k = i * 3;
      const wx = tile.x + positions[k];
      const wz = tile.z + positions[k + 2];
      const key = wx + '/' + wz;
      let index = welded.get(key);
      if (index === undefined) {
        index = welded.size + 1;
        welded.set(key, index);
        const r = linearToChannel(colors[k]);
        const g = linearToChannel(colors[k + 1]);
        const b = linearToChannel(colors[k + 2]);
        vertices.push(`v ${wx} ${positions[k + 1]} ${wz} ${r} ${g} ${b}`);
      }
      local[i] = index;
      return index;
    }
    for (let k = 0; k < indices.length; k += 3) {
      faces.push(`f ${vertex(indices[k])} ${vertex(indices[k + 1])} ${vertex(indices[k + 2])}`);
    }
  }
  return vertices.join('\n') + '\n' + faces.join('\n') + '\n';
}

/** @param {import('./contracts').Field} field */
export function makePatchOBJ(field, x, z) {
  const cx = patchCenter(x);
  const cz = patchCenter(z);
  const heights = new Float64Array(ROW * ROW);
  for (let j = 0; j < ROW; j++) {
    for (let i = 0; i < ROW; i++) {
      heights[j * ROW + i] = field.height(cx + i * STEP - HALF_PATCH, cz + j * STEP - HALF_PATCH);
    }
  }

  const lines = [
    '# Terrain patch in metres; Y up, +Z south, sea level Y=0',
    `# center_xz_m ${cx} ${cz}`,
    'o Terrain',
  ];
  for (let j = 0; j < ROW; j++) {
    const dz = j * STEP - HALF_PATCH;
    const north = Math.max(0, j - 1);
    const south = Math.min(CELLS, j + 1);
    for (let i = 0; i < ROW; i++) {
      const dx = i * STEP - HALF_PATCH;
      const west = Math.max(0, i - 1);
      const east = Math.min(CELLS, i + 1);
      const h = heights[j * ROW + i];
      const dhdx = (heights[j * ROW + east] - heights[j * ROW + west]) / ((east - west) * STEP);
      const dhdz = (heights[south * ROW + i] - heights[north * ROW + i]) / ((south - north) * STEP);
      const rgb = field.color(cx + dx, cz + dz, h, Math.hypot(dhdx, dhdz));
      lines.push(`v ${dx} ${h.toFixed(4)} ${dz} ${channel[(rgb >>> 16) & 255]} ${channel[(rgb >>> 8) & 255]} ${channel[rgb & 255]}`);
    }
  }

  lines.push('s 1');
  for (let j = 0; j < CELLS; j++) {
    for (let i = 0; i < CELLS; i++) {
      const nw = 1 + j * ROW + i;
      const sw = nw + ROW;
      lines.push(`f ${nw} ${sw} ${nw + 1}`, `f ${nw + 1} ${sw} ${sw + 1}`);
    }
  }
  return lines.join('\n') + '\n';
}
