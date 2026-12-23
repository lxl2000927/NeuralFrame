type ComponentVersionParts = {
  version: string;
  stage: number;
  revision: string;
  hotfix: string;
};

export function componentVersionParts(raw?: string | null, prerelease?: boolean): ComponentVersionParts;
export function compareVersionParts(a: ComponentVersionParts, b: ComponentVersionParts): number;
export function compareVersionStrings(a?: string | null, b?: string | null): number;
