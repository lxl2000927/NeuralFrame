import { useLayoutEffect, useReducer } from "react";
import { getBridge } from "../bridge";
import { errorText, gamePathKey } from "../domain";
import type { Details, Status } from "../types";
import { createInspectionStore, type InspectionResult } from "./inspectionCache";

const detailsStore = createInspectionStore<Details>({ formatError: errorText, normalizeDir: gamePathKey });
const statusStore = createInspectionStore<Status>({ formatError: errorText, normalizeDir: gamePathKey });

const listeners = new Set<(dir: string) => void>();

// 保存可能在原编辑器卸载后才完成，按目录通知当前实例重新读取。
export function useInspectionRevision(dir: string) {
  const [revision, update] = useReducer((value: number) => value + 1, 0);
  useLayoutEffect(() => {
    const target = gamePathKey(dir);
    const notify = (changed: string) => { if (gamePathKey(changed) === target) update(); };
    listeners.add(notify);
    return () => { listeners.delete(notify); };
  }, [dir]);
  return revision;
}

export function invalidateGameInspection(dir: string) {
  detailsStore.invalidate(dir);
  statusStore.invalidate(dir);
  for (const notify of listeners) notify(dir);
}

function readDetails(dir: string) {
  return getBridge().details(dir, "selection");
}
function readStatus(dir: string, profile: string) {
  return getBridge().enhancedStatus(dir, profile || undefined, "selection");
}

function useInspection<T extends InspectionResult>(
  store: ReturnType<typeof createInspectionStore<T>>,
  read: (dir: string, profile: string) => Promise<T>,
  dir: string,
  profile: string,
  active: boolean,
  revision: number,
  refreshToken: number,
) {
  const [, update] = useReducer((value: number) => value + 1, 0);
  const key = JSON.stringify([gamePathKey(dir), profile, refreshToken]);
  const rendered = store.get(key);
  const valueAtRender = rendered?.value;
  useLayoutEffect(() => {
    if (!dir || !active) return;
    let subscribed = true;
    const { entry, started, release } = store.acquire(key, dir, () => read(dir, profile));
    // A warm hit was already rendered. A promise that settled between
    // render and subscription still needs to notify this editor.
    if (!started && valueAtRender && entry.value === valueAtRender) return release;
    if (started) update();
    void entry.promise.then(() => {
      if (subscribed) update();
    });
    return () => {
      subscribed = false;
      release();
    };
  }, [store, read, dir, profile, key, active, revision]);
  return rendered;
}

export function useGameDetails(dir: string, active: boolean, revision: number, refreshToken: number) {
  return useInspection(detailsStore, readDetails, dir, "", active, revision, refreshToken);
}

export function useGameStatus(dir: string, profile: string, active: boolean, revision: number, refreshToken: number) {
  return useInspection(statusStore, readStatus, dir, profile, active, revision, refreshToken);
}
