import test from 'node:test';
import assert from 'node:assert/strict';
import { createMotionFrames } from "../ui/src/motionFrames.ts";
import { createFrameBudget, edgeTravel, lightResponse, pillStretch, resistEdge, slideDuration } from '../ui/src/motionTiming.ts';
import { SPRINGS, stepSpring } from '../ui/src/liquid-glass/engine.ts';
import { linkLensProgram } from '../ui/src/liquid-glass/lensProgram.ts';
import { createTransferProgress, transferMeter } from '../ui/src/transferProgress.ts';

test('selection travel is symmetric, distance aware and bounded for very long lists', () => {
  for (const released of [false, true]) {
    const samples = [0, 10, 60, 120, 280, 420, 1300, 1e8].map(distance => {
      assert.equal(slideDuration(distance, released), slideDuration(-distance, released));
      return slideDuration(distance, released);
    });
    assert.deepEqual(samples, samples.toSorted((a,b) => a-b));
    assert.equal(samples.at(-1), released ? 240 : 280);
    assert.ok(samples[0] >= 140);
  }
  assert.ok(slideDuration(60) >= 230 && slideDuration(220) >= 240);
  assert.ok(slideDuration(95, true) < slideDuration(95));
});

test('the liquid pill stretches along a stroke and relaxes while held still', () => {
  for (const full of [false, true]) {
    const hold = pillStretch(0, 0, 0, full);
    const right = pillStretch(2, 0, 0, full);
    const down = pillStretch(0, 2, 0, full);
    assert.deepEqual(right, pillStretch(-2, 0, 0, full));
    assert.deepEqual(down, pillStretch(0, -2, 0, full));
    assert.ok(right.x > hold.x && right.y < hold.y && down.y > hold.y && down.x < hold.x);
    assert.ok(right.x < .1 && down.y < .11);
    assert.deepEqual(right, pillStretch(400, 0, -1, full));
    for (const hz of [60, 90, 120, 144, 165, 240]) {
      let previous = right;
      for (let frame = 1; previous.moving; ++frame) {
        const age = frame * 1000 / hz;
        assert.ok(age <= 120 + 1000 / hz);
        const next = pillStretch(2, 0, age, full);
        assert.ok(next.x <= previous.x && next.y >= previous.y);
        previous = next;
      }
      assert.deepEqual(previous, hold);
    }
  }
  assert.ok(pillStretch(2, 0, 0, true).x > pillStretch(2, 0, 0, false).x);
});

test('edge scrolling and lens lighting are independent of refresh rate and clamp long pauses', () => {
  for (const hz of [60,90,120,144,165,240]) {
    let distance = 0, light = 0;
    for (let i = 0; i < hz; ++i) {
      distance += edgeTravel(15, 100, 1000 / hz);
      light += (1 - light) * lightResponse(1 / hz);
    }
    assert.ok(Math.abs(distance + 180) < 1e-8);
    assert.ok(Math.abs(light - lightResponse(1)) < 1e-8);
  }
  assert.equal(edgeTravel(100, 0, 2000), 24);
  assert.equal(edgeTravel(100, 40, 16), 0);
});

test('elastic travel never overflows track padding and has a strict nonelastic mode', () => {
  assert.equal(resistEdge(65, 4, 90, 2), 65);
  assert.equal(resistEdge(-200, 4, 90, 0), 4);
  assert.equal(resistEdge(200, 4, 90, 0), 90);
  let previous = 0;
  for (const extra of [.25, 1, 2, 10, 100, 1e6]) {
    const dx = resistEdge(90 + extra, 4, 90, 2) - 90;
    assert.ok(dx > previous && dx < 2 && dx < extra);
    assert.ok(Math.abs(dx - (4 - resistEdge(4 - extra, 4, 90, 2))) < 1e-9);
    previous = dx;
  }
});

test('press, release and mid-flight reversal are time based at 60–240 Hz', () => {
  for (const spring of [SPRINGS.press, SPRINGS.slide, SPRINGS.drag]) {
    const samples = [];
    for (const hz of [60, 90, 120, 144, 165, 240]) {
      const state = { x:0, v:0 };
      let elapsed = 0, peak = 0;
      while (elapsed < .09) {
        const dt = Math.min(1 / hz, .09 - elapsed);
        stepSpring(state, 1, spring, dt);
        elapsed += dt;
      }
      samples.push(state.x);
      while (elapsed < .16) {
        const dt = Math.min(1 / hz, .16 - elapsed);
        stepSpring(state, 1, spring, dt);
        peak = Math.max(peak, state.x);
        elapsed += dt;
      }
      let moving = true;
      for (let tick = 0; tick < hz && moving; tick++) {
        moving = stepSpring(state, 0, spring, 1 / hz);
        assert.ok(state.x >= -.04 && state.x < 1.05);
      }
      assert.ok(peak > .85 && peak < 1.05);
      assert.equal(moving, false);
      assert.deepEqual(state, { x:0, v:0 });
    }
    assert.ok(Math.max(...samples) - Math.min(...samples) < 1e-6);
  }
});

test('both renderers share an adaptive pixel budget without counting idle time or duplicate frames', () => {
  const budget = createFrameBudget();
  let now = 0;
  const sample = (interval, count) => {
    for (let i=0; i<count; i++) {
      budget.sample(now += interval);
      budget.sample(now);
    }
  };
  const quality = (dpr, full=false) => budget.pixelRatio(dpr, full, 5000);
  sample(1000/144, 70);
  assert.equal(quality(2), 1.5);
  assert.equal(quality(4, true), 2);
  sample(850, 12);
  sample(1000/60, 4);
  assert.equal(quality(2), 1.5);
  sample(34, 8);
  assert.equal(quality(2), 1);
  assert.ok(quality(1) < 1 && quality(1) >= .75);
  sample(1000/144, 24);
  assert.equal(quality(2), 1);
  sample(1000/144, 30);
  assert.equal(quality(2), 1.5);
  for (const full of [false,true]) {
    const area = 2200 * 1200;
    assert.ok(area * budget.pixelRatio(4, full, area) ** 2 <= (full ? 1200000 : 650000) + 1);
  }
});

test('an intermediate ready event never completes the full download or invents a total', () => {
  const pack = { stage:'ready', index:1, count:3, total:100, loaded:100 };
  assert.deepEqual(transferMeter(pack), {multi:true,ready:false,percent:undefined});
  const overall = {...pack,overallLoaded:100,overallTotal:400};
  assert.deepEqual(transferMeter(overall), {multi:true,ready:false,percent:25});
  assert.equal(transferMeter({...overall, index:2, overallLoaded:400}).percent, 99);
  assert.equal(transferMeter({...overall, overallTotal:Infinity}).percent, undefined);
  assert.deepEqual(transferMeter({...overall, index:3, overallLoaded:400}), {multi:true,ready:true,percent:100});
  assert.deepEqual(transferMeter({...pack, count:1}), {multi:false,ready:true,percent:100});
  assert.deepEqual(transferMeter({...overall, stage:'verify'}), {multi:true,ready:false,percent:25});
  assert.deepEqual(transferMeter({...overall, stage:'prepare',index:2}), {multi:true,ready:false,percent:25});
  assert.deepEqual(transferMeter({...overall, stage:'download',overallLoaded:250}), {multi:true,ready:false,percent:62.5});
});

test('inline bytes update the current row without changing the whole catalog snapshot', () => {
  const store = createTransferProgress();
  const seen = [], targets = [];
  const unsubscribe = store.subscribe(() => {
    seen.push(store.getSnapshot()?.loaded);
    const key = store.getTarget();
    if (targets.at(-1) !== key) targets.push(key);
  });
  for (let loaded = 1; loaded <= 50; loaded++) store.publish({kind:'library', id:'abc', loaded});
  store.publish({kind:'runtime', id:'abc', loaded:1});
  store.publish({kind:'prepare', loaded:12});
  store.publish({kind:'prepare', loaded:20});
  store.publish(null);
  unsubscribe();
  store.publish({kind:'library', id:'def', loaded:0});
  assert.equal(seen.length, 54);
  assert.deepEqual(targets, ['library:abc', 'runtime:abc', {kind:'prepare', loaded:12}, {kind:'prepare', loaded:20}, null]);
});

test('one frame drains input before both renderers, and cancellation leaves no idle work', () => {
  let handle = 0;
  const frames = new Map(), order = [];
  const clock = createMotionFrames(cb => { frames.set(++handle, cb); return handle; }, id => frames.delete(id));
  const fire = time => {
    const [id, callback] = frames.entries().next().value;
    frames.delete(id);
    callback(time);
  };
  const unused = clock.paint(() => assert.fail('cancelled paint'));
  clock.paint(time => {
    order.push('lens'+time);
    clock.paint(t => order.push('again'+t));
  });
  clock.input(time => {
    order.push('pointer'+time);
    clock.cancel(unused);
    clock.input(t => order.push('move'+t));
    clock.paint(t => order.push('knob'+t));
  });
  assert.equal(frames.size, 1);
  fire(10);
  assert.deepEqual(order, ['pointer10','lens10','knob10']);
  assert.equal(frames.size, 1);
  fire(17);
  assert.deepEqual(order.slice(3), ['move17','again17']);
  assert.equal(frames.size, 0);
  const last = clock.input(() => assert.fail('cancelled input'));
  clock.cancel(last);
  assert.equal(frames.size, 0);
});

function shaderDriver({parallel = true, lost = false, failFragment = false} = {}) {
  const calls = [], program = {}, released = [];
  let polled = false;
  const gl = {
    VERTEX_SHADER:1, FRAGMENT_SHADER:2, LINK_STATUS:3,
    getExtension: name => parallel && name === 'KHR_parallel_shader_compile' ? {COMPLETION_STATUS_KHR:4} : null,
    createProgram: () => program,
    createShader: type => type === 2 && failFragment ? null : {type},
    shaderSource() {}, compileShader() {}, attachShader() {},
    bindAttribLocation(_program, index, name) { calls.push([index, name]); },
    linkProgram() { calls.push('link'); },
    flush() { calls.push('flush'); },
    isContextLost: () => lost,
    getProgramParameter(_program, key) {
      if (key === this.LINK_STATUS) { calls.push('status'); return true; }
      assert.equal(key, 4);
      calls.push('poll');
      if (polled) return true;
      polled = true;
      return false;
    },
    detachShader() {},
    deleteShader(shader) { released.push(shader.type); },
    deleteProgram() { released.push('program'); },
  };
  return {gl, calls, program, released};
}

test('cold link yields before a blocking status read and releases both shaders', async () => {
  const driver = shaderDriver();
  const result = linkLensProgram(driver.gl, '', '', ['aPos','aUv']);
  assert.deepEqual(driver.calls, [[0,'aPos'], [1,'aUv'], 'link', 'flush', 'poll']);
  assert.equal(await result, driver.program);
  assert.deepEqual(driver.calls.slice(-2), ['poll','status']);
  assert.deepEqual(driver.released, [1,2]);
  const legacy = shaderDriver({parallel:false});
  assert.equal(await linkLensProgram(legacy.gl, '', ''), legacy.program);
  assert.deepEqual(legacy.calls, ['link','status']);
});

test('a cold driver can finish late without polling forever or blocking the input thread', async t => {
  let now = 0;
  const waits = [];
  t.mock.method(performance, 'now', () => now);
  t.mock.method(globalThis, 'setTimeout', (resume, ms) => {
    waits.push(ms);
    now += ms;
    resume();
  });
  for (const linkTime of [39_000, Infinity]) {
    const {gl, program, released} = shaderDriver();
    const status = gl.getProgramParameter.bind(gl);
    gl.getProgramParameter = (target, key) => {
      if (key !== gl.LINK_STATUS) return now >= linkTime;
      assert.ok(now >= linkTime, 'never request blocking status before the driver is ready');
      return status(target, key);
    };
    now = waits.length = 0;
    const result = await linkLensProgram(gl, '', '');
    assert.equal(waits.at(-1), 500);
    assert.ok(waits.length < 250, 'back off on a slow or stalled link');
    if (Number.isFinite(linkTime)) {
      assert.equal(result, program);
      assert.ok(now >= linkTime && now < linkTime + 500);
      assert.deepEqual(released, [1, 2]);
    } else {
      assert.equal(result, null);
      assert.ok(now >= 60_000 && now < 60_500);
      assert.deepEqual(released, [1, 2, 'program']);
    }
  }
});

test('context loss and partial allocation during glass startup leave no pending program', async () => {
  for (const options of [{lost:true},{failFragment:true}]) {
    const driver = shaderDriver(options);
    assert.equal(await linkLensProgram(driver.gl, '', ''), null);
    assert.ok(!driver.calls.includes('status'));
    assert.deepEqual(driver.released, options.lost ? [1,2,'program'] : [1,'program']);
  }
});
