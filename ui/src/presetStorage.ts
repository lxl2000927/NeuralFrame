import { gamePathKey } from "./domain.ts";
import type { GamePreset } from "./types";

type Stored = GamePreset & { id: string };
const prefix = "neuralframe.gamePresets.v1:";
const keyFor = (dir: string) => prefix + gamePathKey(dir);

function keysFor(storage: Storage, dir: string) {
  const canonical = keyFor(dir);
  const keys = [canonical];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key && key !== canonical && key.startsWith(prefix) && keyFor(key.slice(prefix.length)) === canonical) keys.push(key);
  }
  return keys;
}

function readLists(storage: Storage, keys: string[]): Stored[] {
  const presets = new Map<string, Stored>();
  for (const key of keys) {
    const raw = storage.getItem(key);
    if (raw === null) continue;
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) throw Error("本地预设列表无法读取");
    for (const preset of list) {
      if (typeof preset?.id !== "string") throw Error("本地预设列表无法读取");
      if (!presets.has(preset.id)) presets.set(preset.id, preset);
    }
  }
  return [...presets.values()];
}

export function readPresets(storage: Storage, dir: string) {
  return readLists(storage, keysFor(storage, dir));
}

function writeList(storage: Storage, keys: string[], presets: Stored[]) {
  const [destination, ...aliases] = keys;
  storage.setItem(destination, JSON.stringify(presets));
  for (const alias of aliases) storage.removeItem(alias);
}

export function savePresets(storage: Storage, dir: string, presets: Stored[]) {
  writeList(storage, keysFor(storage, dir), presets);
}

export function movePresets(storage: Storage, from: string, to: string) {
  const source = keysFor(storage, from).filter(key => storage.getItem(key) !== null);
  if (!source.length) return;
  const keys = [...new Set([...keysFor(storage, to), ...source])];
  writeList(storage, keys, readLists(storage, keys));
}
