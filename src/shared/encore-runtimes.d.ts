export type EncoreRuntime = 'fg' | 'sr' | 'nr';
type Settings = {runtimeFiles?:EncoreRuntime[];upscaling?:string;neuralMode?:string;mfgMode?:string};
export const kinds: EncoreRuntime[];
export function selected(settings:Settings): EncoreRuntime[];
export function issue(settings:Settings): string|null;
