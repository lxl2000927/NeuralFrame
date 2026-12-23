export type OptiField = "RunBeforeSR" | "WorkingScale" | "Passes" | "Intensity";
export type AccelerationField = "AmpereMfgSrMode" | "AmpereMfgRrMode";
export type ResolutionOption = "WorkingScale" | "ScalingDownscaler" | "Transfer" | "PrivateUpscaler" |
  "SpatialCompression" | `Spatial${"Center"|"Work"|"Offset"|"Shift"}${"X"|"Y"}`;
export type PassOption = ResolutionOption | "Reapply" | "BorrowTransformer" | "BorrowBelow" | "BorrowLevel" |
  "Preset" | "Style" | "Intensity" | "LocalStructure" | "LocalTone" | "SkinStructure" | "AutoMask";
export type PassField = `Pass${2|3}${PassOption}`;
export type OptiValues = Partial<Record<OptiField | PassField | AccelerationField,string>>;
export const passOptions: Readonly<Record<PassOption,readonly string[]>>;
export const resolutionOptions: Readonly<Record<ResolutionOption,readonly string[]>>;
export function nrFields(version?:string | null):Readonly<Partial<Record<OptiField | PassField,readonly string[]>>>;
export function passesSupported(version?:string | null):boolean;
export function passState(values:OptiValues):{count:number;independent:boolean;borrowing:boolean};
export const accelerationFields: Readonly<Record<AccelerationField,readonly string[]>>;
export function accelerationSupported(version?:string | null):boolean;
export function xemfgGameMaxFramesSupported(version?:string | null):boolean;
export function accelerationSupport(version:string,windows:boolean,gpu?:{name?:string; driver?:string; nvidiaPresent?:boolean|null}):{sr:boolean;rr:boolean};
export function accelerationChanges(change?:OptiChange):AccelerationField[];
export type OptiChange = {version:string; values:OptiValues};
export const fields: Readonly<Record<OptiField,readonly string[]>>;
export function supported(version?:string | null):boolean;
export function presetsSupported(version?:string | null):boolean;
export function valid(change:unknown,version:string):boolean;
