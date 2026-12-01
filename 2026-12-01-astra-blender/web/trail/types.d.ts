import type {Preset, Field} from '../terrain/contracts';
export interface Site { x: number; z: number }
export interface Course extends Field { preset: Preset; seed: number; start: Site; spring: Site; beacon: Site }
export interface Run extends Site {
  heading: number; stamina: number; distance: number; seconds: number; climb: number;
  lowest: number; springSeen: boolean; sampled: boolean; finished: boolean; trail: Site[];
}
export interface Controls { forward: number; side: number; sprint: boolean }
