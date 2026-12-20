import type { Game } from "../../ui/src/types";
export function matchesQuery(game: Game, query: string, launcherLabel?: string): boolean;
export function exeNamesFor(game: Game): string[];
export function matchedExecutable(game: Game, query: string): string | undefined;

export function matches(
  game: Game,
  filters: { query?: string; api?: string; dlss?: string; addon?: string; favorite?: string },
  newDlss?: string | null,
): boolean;
export function versions(games: Game[]): string[];
export function hasDlss(game: Game): boolean;
export function canInstall(game: Game): boolean;
export function isInstalled(game: Game, newDlss?: string | null): boolean;
export function hasDlssUpdate(game: Game, newDlss?: string | null): boolean;
export function isNewerVersion(candidate?: string | null, current?: string | null): boolean;
export function apiKey(game: Game): string;
