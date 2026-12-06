import test from "node:test";
import assert from "node:assert/strict";
import {
  VERIFICATION_FRESH_MS, freshVerificationSample, parseVerificationTrace, recordVerificationSample,
  serializeVerificationTrace, verificationHistory, verificationTraceKey,
} from "../ui/src/features/verificationTrace.ts";

const now = 1_800_000_000_000;
const fingerprint = JSON.stringify(["feeder", "applied-at", [["a.dll", "sha"]]]);
const record = (trace, observed, options = {}) => recordVerificationSample(trace, {
  fingerprint, route: "feeder", observed, now: now + (options.offset || 0),
});

test("a single observed output is recorded as that output only", () => {
  const trace = record(null, {frame: now - 1000});
  assert.deepEqual(trace.samples, {frame: now - 1000});
  assert.deepEqual(verificationHistory(trace, fingerprint),
    [{output: "frame", at: now - 1000, current: true}]);
  assert.ok(!verificationHistory(trace, fingerprint).some(row => row.output === "neural"),
    "a frame sample cannot stand in for neural rendering");
});

test("both outputs keep their own success times for the same combination", () => {
  const neuralAt = now - 4000, frameAt = now - 1000;
  const first = record(null, {neural: neuralAt});
  const both = record(first, {frame: frameAt});
  assert.deepEqual(both.samples, {neural: neuralAt, frame: frameAt});
  assert.deepEqual(verificationHistory(both, fingerprint), [
    {output: "neural", at: neuralAt, current: true},
    {output: "frame", at: frameAt, current: true},
  ]);
  // Recording one output again does not move the other one's time.
  const later = record(both, {frame: frameAt + 500});
  assert.deepEqual(later.samples, {neural: neuralAt, frame: frameAt + 500});
  assert.equal(record(later, {neural: neuralAt, frame: frameAt}), null);
  assert.deepEqual(record(later, {neural: now, frame: frameAt}).samples, {neural: now, frame: frameAt + 500});
});

test("expired or future-dated samples are not recorded, and freshness stays the existing window", () => {
  assert.equal(freshVerificationSample(now - VERIFICATION_FRESH_MS, now), true);
  assert.equal(freshVerificationSample(now - VERIFICATION_FRESH_MS - 1, now), false);
  assert.equal(freshVerificationSample(now + 2000, now), true);
  assert.equal(freshVerificationSample(now + 2001, now), false);
  assert.equal(freshVerificationSample(undefined, now), false);
  assert.equal(freshVerificationSample(0, now), false);

  const expired = record(null, {neural: now - VERIFICATION_FRESH_MS - 1});
  assert.equal(expired, null, "an expired sample is not new evidence");
  const future = record(null, {frame: now + 5000});
  assert.equal(future, null);
  assert.equal(parseVerificationTrace(JSON.stringify({fingerprint, route: "feeder", at: 1e20})), null);
  const fresh = record(null, {frame: now - 10});
  assert.equal(fresh.samples.frame, now - 10);
});

test("an old generic record is kept untyped and never guessed into an output", () => {
  const old = JSON.stringify({fingerprint, route: "feeder", at: now - 60_000});
  const trace = parseVerificationTrace(old);
  assert.deepEqual(trace.samples, {});
  assert.equal(trace.legacyAt, now - 60_000);
  assert.deepEqual(verificationHistory(trace, fingerprint),
    [{output: null, at: now - 60_000, current: true}]);
  // A new typed sample upgrades the record without relabeling the old time.
  const upgraded = record(trace, {neural: now - 1000});
  assert.deepEqual(upgraded.samples, {neural: now - 1000});
  assert.equal(upgraded.legacyAt, now - 60_000);
  assert.deepEqual(verificationHistory(upgraded, fingerprint),
    [{output: "neural", at: now - 1000, current: true}]);
  // Round trips through the stored JSON shape.
  assert.deepEqual(parseVerificationTrace(serializeVerificationTrace(upgraded)), upgraded);
  assert.equal(parseVerificationTrace("{not json"), null);
  assert.equal(parseVerificationTrace(JSON.stringify({fingerprint, route: "feeder"})), null);
});

test("a different executable or combination cannot borrow another one's evidence", () => {
  assert.notEqual(verificationTraceKey("D:\\Games\\A", "D:\\Games\\A\\a.exe"),
    verificationTraceKey("D:\\Games\\B", "D:\\Games\\B\\a.exe"));
  assert.equal(verificationTraceKey("D:\\Games\\A", "D:\\Games\\A\\a.exe"),
    verificationTraceKey("D:\\Games\\A", "D:\\Games\\A\\a.exe"));
  const first = record(null, {neural: now - 5000, frame: now - 4000});
  // The same key but a different deployed combination starts with its own samples.
  const moved = record(first, {frame: now - 1000}, {});
  const other = recordVerificationSample(first, {
    fingerprint: JSON.stringify(["other", "applied-at"]), route: "feeder",
    observed: {frame: now - 1000}, now,
  });
  assert.deepEqual(other.samples, {frame: now - 1000});
  assert.ok(!other.samples.neural, "a previous combination's neural sample is not reused");
  assert.equal(other.legacyAt, undefined);
  assert.deepEqual(verificationHistory(other, fingerprint), [
    {output: "frame", at: now - 1000, current: false},
  ]);
  assert.deepEqual(verificationHistory(first, "another-fingerprint").map(row => row.current),
    [false, false]);
  assert.deepEqual(moved.samples, {neural: now - 5000, frame: now - 1000},
    "re-recording the same combination keeps both samples and moves only the observed one");
});
