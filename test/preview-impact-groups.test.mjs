import test from "node:test";
import assert from "node:assert/strict";
import {
  IMPACT_GROUP_LIMIT, groupImpactEntries, locateRows, shortenedGroup, toggleImpactLocation,
} from "../ui/src/features/previewImpact.ts";

const entry = (over = {}) => ({
  role: "config", scope: "game", action: "write", file: "a.ini", path: "a.ini", ...over,
});
const sharedRoot = "C:\\Users\\player\\AppData\\Roaming\\NeuralFrame\\reshade-vulkan\\";
const entries = [
  entry({role: "shader", file: "a.fxh", path: "a.fxh", version: "6.8.0"}),
  entry({role: "shader", file: "b.fxh", path: "b.fxh"}),
  entry({role: "config", file: "ReShade.ini", path: "ReShade.ini"}),
  entry({role: "config", scope: "shared", file: "ReShade64.json", path: sharedRoot + "ReShade64.json"}),
  entry({role: "record", scope: "shared", file: "installs.json", path: sharedRoot + "installs.json"}),
];

test("mixed entries group by role, scope, action and provider while keeping display and locate keys apart", () => {
  const groups = groupImpactEntries(entries);
  assert.deepEqual(groups.map(group => [group.role, group.scope, group.files]), [
    ["config", "game", ["ReShade.ini"]],
    ["config", "shared", [sharedRoot + "ReShade64.json"]],
    ["shader", "game", ["a.fxh", "b.fxh"]],
    ["record", "shared", [sharedRoot + "installs.json"]],
  ]);
  assert.deepEqual(groups.find(group => group.role === "shader").items, ["a.fxh 6.8.0", "b.fxh"]);
  assert.equal(groups.find(group => group.role === "shader").key, "game:shader:write:");
  // The group order follows the dialog reading order, not the entry order.
  assert.deepEqual(groupImpactEntries([entry({role: "record"}), entry({role: "input"})]).map(group => group.role),
    ["input", "record"]);
});

test("long groups are shortened but keep every file for locating", () => {
  const long = groupImpactEntries(Array.from({length: IMPACT_GROUP_LIMIT + 2}, (_, index) =>
    entry({role: "shader", file: `s${index}.fxh`, path: `s${index}.fxh`})))[0];
  const {shown, hidden} = shortenedGroup(long);
  assert.equal(shown.length, IMPACT_GROUP_LIMIT);
  assert.equal(hidden, 2);
  assert.equal(long.files.length, IMPACT_GROUP_LIMIT + 2);
  assert.deepEqual(shortenedGroup(groupImpactEntries([entries[0]])[0]), {shown: ["a.fxh 6.8.0"], hidden: 0});
});

test("locating narrows the file rows to one group and clearing restores the full table", () => {
  const groups = groupImpactEntries(entries);
  const group = role => groups.find(item => item.role === role);
  const changed = [{rel: "a.fxh"}, {rel: "b.fxh"}, {rel: "ReShade.ini"}];
  const kept = [{rel: "nvngx_dlss.dll"}];
  assert.deepEqual(locateRows(changed, null), changed, "no location shows every row");
  assert.deepEqual(locateRows(kept, null), kept);

  const located = toggleImpactLocation(null, group("shader"));
  assert.equal(located, group("shader"));
  assert.deepEqual(locateRows(changed, located), [{rel: "a.fxh"}, {rel: "b.fxh"}]);
  assert.deepEqual(locateRows(kept, located), [], "a group never borrows rows outside its files");

  assert.equal(toggleImpactLocation(located, group("shader")), null, "clicking the same group clears it");
  const switched = toggleImpactLocation(located, group("config"));
  assert.deepEqual(locateRows(changed, switched), [{rel: "ReShade.ini"}]);
});

test("shared and unknown rows locate only through their own group", () => {
  const groups = groupImpactEntries(entries);
  const shared = groups.find(group => group.scope === "shared" && group.role === "record");
  const sharedRows = [{rel: sharedRoot + "installs.json"}, {rel: sharedRoot + "ReShade64.json"}];
  assert.deepEqual(locateRows(sharedRows, shared), [{rel: sharedRoot + "installs.json"}]);
  const unknownRows = [{rel: "mystery.bin"}];
  for (const group of groups) assert.deepEqual(locateRows(unknownRows, group), [],
    "unclassified files never appear behind a classified group");
});
