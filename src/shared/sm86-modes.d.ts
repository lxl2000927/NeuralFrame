export function srModes(route:string,buildId?:string):readonly string[];
export function supportsQuality(route:string,buildId?:string):boolean;
export function defaultBuild(route:string):string;
export function silverPalaceClient(exe?:string):boolean;
export const silverPalaceNotice:string;
export function silverPalaceRisk(exe?:string,route?:string|null,build?:string,engine?:string,enabled?:boolean|null):boolean;
