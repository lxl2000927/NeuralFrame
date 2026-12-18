import type {PresetBuild, createPreset} from "./preset-contract";

type Preset = ReturnType<typeof createPreset>;
type Catalog = {
  ok:boolean;
  packages:{id:string;component:string;version:string;present:boolean;files?:{rel:string;sha256:string}[]}[];
  runtimePacks:{id:string;component:string;version:string;downloaded:boolean;stored?:boolean;sha256?:string;files?:{path:string;sha256:string}[]}[];
};
export type BuildDifference = {
  wanted:PresetBuild;
  local?:PresetBuild;
  count:number;
  state:"match"|"unknown"|"missing"|"different-package"|"different-files"|"default";
};
export function describeBuilds(preset:Preset,library?:Catalog):Preset;
export function comparePreset(preset:Preset,library?:Catalog,selected?:Record<string,string>):BuildDifference[];
