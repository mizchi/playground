/** Distances and heights are metres. y is up, positive z is south, sea level is zero. */
export type Preset = 'alpine' | 'canyon' | 'volcanic';
export type Height = (x: number, z: number) => number;
export type Color = (x: number, z: number, height: number, slope: number) => number;
export interface Field { height: Height; /** 0xRRGGBB sRGB */ color: Color }
export type FieldFactory = (preset: Preset, seed: number) => Field;
/** Square leaves in fixed world space; (x,z) is the minimum corner. mask records coarse neighbours. */
export interface Tile { key: string; x: number; z: number; size: number; mask: number; cornerLevels: number }
export type SelectTiles = (x: number, z: number) => Tile[];
/** Positions local to the tile x/z corner. Vertex normals face up. Colors are linear-sRGB. */
export interface MeshData {
  positions: Float32Array; normals: Float32Array; colors: Float32Array; indices: Uint16Array
}
export type BuildTile = (tile: Tile, field: Field) => MeshData;
