export const SCHEMA:'neuralframe-game-preset';
export const VERSION:1;
export const MAX_PRESET_BYTES:number;
export function encodePreset(preset:ReturnType<typeof createPreset>):string;
export type PresetBuild = {
  kind:"package"|"runtime";component:string;packageId:string;version?:string;
  archiveSha256?:string;files?:{name:string;sha256:string}[];
};
export function normalizePresetModel(input:Record<string,unknown>,pinned?:boolean):Record<string,unknown>;
export function createPreset(input:{name:string;gameName:string;route:string;createdAt?:string;settings:Record<string,unknown>;builds?:PresetBuild[]}):{
  schema:'neuralframe-game-preset';version:1;name:string;gameName:string;route:string;createdAt:string;settings:Record<string,unknown>;builds?:PresetBuild[];
};
export function parsePreset(encoded:string):ReturnType<typeof createPreset>;
export function presetMatches(preset:ReturnType<typeof createPreset>,route:string,gameName:string):boolean;
