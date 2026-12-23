'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { expect } = require('@playwright/test');
const { captureSurface } = require('./qa-surface-motion.cjs');
const { launchFixture } = require('../test/fixtures/launch-electron.cjs');
const { qaOutput } = require('../test/fixtures/qa-output.cjs');

const center = async locator => {
  const { x, y, width, height } = await locator.boundingBox();
  return [x + width / 2, y + height / 2];
};

async function settle(target) {
  await target.evaluate(async el => {
    getComputedStyle(el).transform;
    await Promise.allSettled(el.getAnimations().map(m => m.finished));
  });
}

// Measure the composited result. Looking at backgroundColor alone misses an
// opaque WebGL canvas obscuring the selected face or blurring the text.
async function compareFace(app, before, after) {
  return app.evaluate(({ nativeImage }, pair) => {
    const [a, b] = pair.map(png => nativeImage.createFromBuffer(Buffer.from(png, 'base64')));
    const { width, height } = a.getSize();
    if (width !== b.getSize().width || height !== b.getSize().height) throw Error('Moving crop');
    const held = a.toBitmap(), landed = b.toBitmap();
    function sample(left, right) {
      let n = 0, error = 0, high = 0, low = 255;
      const first = [0, 0, 0], second = [0, 0, 0];
      for (let y = Math.ceil(height * .30); y < height * .70; y++) {
        for (let x = Math.ceil(width * left); x < width * right; x++) {
          const i = 4 * (y * width + x);
          for (let c = 0; c < 3; c++) {
            first[2-c] += held[i+c];
            second[2-c] += landed[i+c];
            error += Math.abs(held[i+c] - landed[i+c]);
          }
          const light = .21 * held[i+2] + .72 * held[i+1] + .07 * held[i];
          high = Math.max(high, light);
          low = Math.min(low, light);
          n++;
        }
      }
      const hex = sum => '#' + sum.map(v => Math.round(v / n).toString(16).padStart(2,'0')).join('');
      return { held: hex(first), landed: hex(second), error: +(error / (3*n)).toFixed(2), range: Math.round(high-low) };
    }
    return { face: sample(.095, .21), text: sample(.27, .73) };
  }, [before, after].map(image => image.toString('base64')));
}

async function verifyTone(app, page, theme, output) {
  const strip = page.locator('.game-detail .tabs-capsule');
  const pill = strip.locator('.sliding-pill');
  const from = strip.getByRole('tab', {name:'画质与补帧', exact:true});
  const to = strip.getByRole('tab').nth(1);
  await expect(from).toHaveAttribute('aria-selected', 'true');
  await expect(strip).toHaveAttribute('data-pill-ready','true');
  await expect(page.locator('.game-detail .skeleton')).toHaveCount(0);
  // A theme change can leave the entire page translating even after the
  // selected pill has settled. Measure both targets after the page comes to rest.
  await settle(page.locator('.page-slot:not([hidden])'));
  await settle(pill);
  await from.hover();
  const a = await center(from), b = await center(to);
  const box = await from.boundingBox();
  const clip = { x: Math.floor(box.x), y: Math.floor(box.y), width: Math.ceil(box.width), height: Math.ceil(box.height) };
  async function snapshot(bounds, phase) {
    // Electron can return the previous compositor surface even after layout
    // reaches the target. Flush it, then sample on the next frame, without
    // releasing pointer capture or selecting a frame based on its color.
    await captureSurface(app, bounds);
    await page.evaluate(() => new Promise(requestAnimationFrame));
    const bytes = await captureSurface(app, bounds);
    if (output) fs.writeFileSync(path.join(output, theme+'-'+phase+'.png'), bytes);
    return bytes;
  }
  const snap = phase => snapshot(clip, phase);
  async function waitForDragFrame(tab) {
    // The last pointer event queues a frame. A matching label and lens can
    // still be one mouse step behind, with the rim inside the color sample.
    await expect(tab).toHaveAttribute('data-pill-preview', '');
    await expect.poll(() => tab.evaluate(el => {
      const target = el.getBoundingClientRect();
      const face = el.closest('.tabs-capsule').querySelector('.sliding-pill').getBoundingClientRect();
      // Compare centers so the glass can still stretch during the gesture.
      return Math.hypot(face.x + face.width / 2 - target.x - target.width / 2,
        face.y + face.height / 2 - target.y - target.height / 2);
    }), { message: 'Dragged glass must reach the tab before sampling its color' }).toBeLessThan(1);
  }
  await page.mouse.down();
  await page.mouse.move(...b, { steps: 6 });
  await page.mouse.move(...a, { steps: 6 });
  await expect(strip).toHaveAttribute('data-dragging', '');
  await waitForDragFrame(from);
  const lens = strip.locator(':scope > .selection-lens');
  const accelerated = await page.evaluate(() => window.motionQA.webgl);
  if (accelerated) {
    await expect(lens).toHaveCSS('opacity', '1');
    await expect.poll(() => lens.evaluate(canvas => {
      const ctx = canvas.getContext('2d'), {width:w, height:h} = canvas;
      const pixels = ctx.getImageData(w >> 1, 0, 1, h).data;
      const face = canvas.parentElement.querySelector('.sliding-pill').getBoundingClientRect();
      const edge = canvas.getBoundingClientRect();
      // A barely visible hairline also has nonzero alpha. Both lips of the
      // moving glass should be distinct while leaving the label area clear.
      const alpha = pixels.filter((v,i) => i % 4 === 3);
      const third = Math.floor(h / 3);
      return {
        aligned: ['x','y','width','height'].every(prop => Math.abs(face[prop]-edge[prop]) < 1),
        rim: alpha.slice(0,third).some(v => v > 140) && alpha.slice(-third).some(v => v > 140),
        center: Math.max(...alpha.slice(third, -third)),
      };
    })).toEqual({aligned:true, rim:true, center:0});
  }
  const held = await snap('held');
  await expect(strip).toHaveAttribute('data-dragging','');
  await page.mouse.up();
  await expect(lens).toHaveCount(0);
  await settle(pill);
  await expect(from).toHaveAttribute('aria-selected', 'true');
  const landed = await snap('landed');
  const metrics = await compareFace(app, held, landed);
  assert.ok(metrics.face.error < 6, 'Drag face color changed '+JSON.stringify(metrics));
  assert.ok(metrics.text.error < 8 && metrics.text.range > 65, 'Label changed or lost contrast '+JSON.stringify(metrics));
  // Moving to a different tab used to change the text weight and icon tint
  // only after release. Compare the actual destination, including its text.
  const rect = await to.boundingBox();
  const dest = {x:Math.floor(rect.x), y:Math.floor(rect.y), width:Math.ceil(rect.width), height:Math.ceil(rect.height)};
  const capture = phase => snapshot(dest, 'cross-'+phase);
  await page.mouse.move(...a);
  await page.mouse.down();
  await page.mouse.move(...b, {steps:8});
  await waitForDragFrame(to);
  await expect(from).toHaveAttribute('aria-selected','true');
  await expect(to).toHaveAttribute('aria-selected','false');
  const preview = await capture('held');
  await expect(to).toHaveAttribute('data-pill-preview','');
  await page.mouse.up();
  await expect(strip.locator('[data-pill-preview]')).toHaveCount(0);
  await expect(to).toHaveAttribute('aria-selected','true');
  await expect(lens).toHaveCount(0);
  await settle(pill);
  const cross = await compareFace(app, preview, await capture('landed'));
  assert.ok(cross.face.error < 6 && cross.text.error < 8 && cross.text.range > 65,
    'Cross-tab release changed the glass or label '+JSON.stringify(cross));
  await from.click();
  await settle(pill);
  console.log(theme, accelerated ? 'WebGL' : 'CSS fallback', JSON.stringify({metrics,cross}));
}

async function checkInterruption(page) {
  const strip = page.locator('.home-segments');
  const radios = strip.getByRole('radio');
  await expect(strip).toHaveAttribute('data-pill-ready', 'true');
  await settle(page.locator('.page-slot:not([hidden])'));
  const a = await center(radios.first()), b = await center(radios.last());
  for (const cancel of ['Escape', 'blur', 'outside']) {
    await page.mouse.move(...a);
    await page.mouse.down();
    await page.mouse.move(...b, {steps:3});
    await expect(strip).toHaveAttribute('data-dragging', '');
    await expect(radios.last()).toHaveAttribute('data-pill-preview','');
    await expect(radios.first()).toBeChecked();
    if (cancel === 'Escape') await page.keyboard.press('Escape');
    else if (cancel === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    else await page.mouse.move(b[0], b[1]+55);
    await page.mouse.up();
    await expect(radios.first()).toBeChecked();
    await expect(strip).not.toHaveAttribute('data-dragging', '');
    await expect(strip.locator('[data-pill-preview]')).toHaveCount(0);
    // A synthetic blur never gets its matching OS focus event. Do not leave
    // the next foreground drag in the running game's background mode.
    if (cancel === 'blur') {
      await expect(page.locator('html')).toHaveAttribute('data-background', '');
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(page.locator('html')).not.toHaveAttribute('data-background');
    }
  }
  // Re-grab during recovery; the final choice wins, even on a fast release.
  await page.mouse.move(...a);
  await page.mouse.down();
  await page.mouse.move(...b, {steps:2});
  await page.mouse.up();
  await expect(radios.last()).toBeChecked();
  await radios.last().press('Home');
  await expect(radios.first()).toBeChecked();
  await settle(strip.locator('.segment-thumb'));
  const end = await center(strip.locator('.segment-thumb'));
  const selected = await center(radios.first());
  assert.ok(Math.hypot(selected[0] - end[0], selected[1] - end[1]) < 1, 'Segment returns to its selected control '+JSON.stringify({a,b,selected,end}));
}

async function checkColdLink(page) {
  // The home page gestures have already finished while completion was held.
  // The first shader must not stall input or replay any of those gestures.
  const result = await page.evaluate(() => {
    const qa = window.motionQA;
    qa.defer = false;
    return {parallel:qa.parallel, polls:qa.polls, early:qa.early, ready:qa.ready};
  });
  if (!result.parallel) return;
  assert.ok(result.polls > 0 && !result.early && !result.ready, JSON.stringify(result));
  await page.waitForFunction(() => window.motionQA.ready === 1);
  await expect(page.locator('.liquid-canvas, .switch-lens')).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.motionQA.early), false);
  console.log('Input remained active during deferred shader linking. No gesture replay.');
}

async function checkDelayedScroll(page) {
  const scroll = page.locator('.game-detail .detail-scroll');
  const trigger = scroll.getByRole('combobox', {name:'渲染资源开销', exact:true});
  await trigger.scrollIntoViewIfNeeded();
  await trigger.evaluate(el => {
    const body = el.closest('.game-tab-content');
    body.style.translate = '0 3px';
    el.focus({preventScroll:true});
    el.click();
  });
  const list = page.getByRole('listbox', {name:'渲染资源开销', exact:true});
  await expect(list).toBeVisible();
  // Finish the entry motion and deliver the earlier focus scroll now. The
  // options must follow the field, even when the two events share one frame.
  await trigger.evaluate(el => {
    el.closest('.game-tab-content').style.removeProperty('translate');
    el.closest('.detail-scroll').dispatchEvent(new Event('scroll'));
  });
  await settle(list);
  const gap = await trigger.evaluate(el => {
    const panel = document.getElementById(el.getAttribute('aria-controls'));
    if (!panel) return null;
    const a = el.getBoundingClientRect(), b = panel.getBoundingClientRect();
    return panel.dataset.side === 'above' ? a.top - b.bottom : b.top - a.bottom;
  });
  assert.ok(gap !== null && Math.abs(gap - 6) < 1, 'Menu lost its anchor. Gap '+gap);
  await scroll.evaluate(el => { el.scrollTop += el.scrollTop > 24 ? -20 : 20; });
  await expect(trigger).toHaveAttribute('aria-expanded','false');
  await expect(list).toHaveCount(0);
  await scroll.evaluate(el => { el.scrollTop = 0; });
  console.log('Delayed focus scroll retains menu alignment. Actual scroll dismisses it.');
}

async function checkHints(page) {
  const copy = page.getByRole('button', { name:'复制游戏目录', exact:true });
  const tip = page.locator('#control-tooltip:popover-open');
  await copy.hover();
  await expect(tip).toHaveText('复制路径');
  await expect(copy).toHaveAttribute('aria-describedby','control-tooltip');
  assert.ok(await tip.evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.top >= 0 && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
  }));
  // Moving immediately to an adjacent control uses the warm skip-delay window.
  const star = page.locator('.game-detail .favorite-button');
  const starLabel = await star.getAttribute('aria-label');
  const warmStarted = Date.now();
  await star.hover();
  await expect(tip).toHaveText(starLabel, { timeout: 260 });
  const warmElapsed = Date.now() - warmStarted;
  assert.ok(warmElapsed < 320, 'Warm tooltip switch took too long: ' + warmElapsed + 'ms');
  assert.equal(await star.getAttribute('aria-describedby'), null, 'Do not repeat an existing accessible label');
  // Escape closes and clears warmup so the next hover waits normally.
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);
  assert.equal(await copy.getAttribute('aria-describedby'), null);
  await page.mouse.move(1,1);
  await expect(tip).toHaveCount(0);
}

async function verifyPopupOriginGeometry(page, trigger, popupLocator, margin, expectedSide) {
  await settle(popupLocator);
  const triggerRect = await trigger.evaluate(el => {
    const r = el.getBoundingClientRect();
    return { left: r.left, width: r.width, top: r.top, bottom: r.bottom };
  });
  const meta = await popupLocator.evaluate(el => {
    const box = el.getBoundingClientRect();
    return {
      origin: el.style.transformOrigin,
      side: el.dataset.side || '',
      left: box.left,
      right: box.right,
      top: box.top,
      bottom: box.bottom,
      width: el.offsetWidth,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    };
  });
  assert.ok(meta.left >= 8 && meta.right <= meta.viewportWidth - 8,
    `Popup clipped horizontally: left=${meta.left}, right=${meta.right}, vw=${meta.viewportWidth}`);
  if (expectedSide) {
    assert.equal(meta.side, expectedSide, `Expected popup side ${expectedSide}, got ${meta.side}`);
  }
  const match = meta.origin.match(/^(-?\d+(?:\.\d+)?)px\s+(top|bottom)$/);
  assert.ok(match, `Popup transformOrigin must use pixel X and top/bottom Y, got: "${meta.origin}"`);
  const actualX = Number(match[1]);
  const actualY = match[2];
  const expectedY = meta.side === 'above' ? 'bottom' : 'top';
  const expectedX = Math.round(Math.max(margin, Math.min(meta.width - margin, triggerRect.left + triggerRect.width / 2 - meta.left)));
  assert.equal(actualY, expectedY,
    `Popup transformOrigin Y mismatch: actual="${meta.origin}", expectedY="${expectedY}", side="${meta.side}"`);
  assert.ok(Math.abs(actualX - expectedX) <= 2,
    `Popup transformOrigin X mismatch: actual=${actualX}px, expected=${expectedX}px (origin="${meta.origin}", triggerCenter=${(triggerRect.left + triggerRect.width / 2).toFixed(1)}, popupLeft=${meta.left.toFixed(1)}, width=${meta.width})`);
  return meta;
}

async function checkInteractionPolish(page) {
  // 1. Game detail scroll container activates data-scrolling guard and releases it.
  const scroll = page.locator('.game-detail .detail-scroll');
  const scrollActivated = await scroll.evaluate(async el => {
    el.scrollTop = 48;
    el.dispatchEvent(new Event('scroll'));
    const active = el.hasAttribute('data-scrolling');
    await new Promise(resolve => setTimeout(resolve, 180));
    const cleared = !el.hasAttribute('data-scrolling');
    el.scrollTop = 0;
    return { active, cleared };
  });
  assert.deepEqual(scrollActivated, { active: true, cleared: true }, 'detail-scroll must toggle data-scrolling');

  // 2. Non-truncated Select trigger avoids redundant native title, and popup transformOrigin matches trigger geometry on both below and above placements.
  const select = page.getByRole('combobox', { name: '渲染资源开销', exact: true });
  await select.hover();
  assert.equal(await select.getAttribute('title'), null, 'Non-truncated Select trigger should not set a redundant native title');
  await select.click();
  await verifyPopupOriginGeometry(page, select, page.locator('.select-popup'), 16);
  await page.keyboard.press('Escape');
  await expect(page.locator('.select-popup')).toHaveCount(0);

  // Force an upward Select flip near the bottom of the viewport and verify origin switches to bottom + trigger center.
  const prevHeightViewport = page.viewportSize();
  await page.setViewportSize({ width: 1280, height: 520 });
  await select.scrollIntoViewIfNeeded();
  await scroll.evaluate((el, trigger) => {
    const r = trigger.getBoundingClientRect();
    const targetTop = window.innerHeight - r.height - 96;
    el.scrollTop += Math.round(r.top - targetTop);
  }, await select.elementHandle());
  await select.click();
  await verifyPopupOriginGeometry(page, select, page.locator('.select-popup'), 16, 'above');
  await page.keyboard.press('Escape');
  await expect(page.locator('.select-popup')).toHaveCount(0);
  await scroll.evaluate(el => { el.scrollTop = 0; });
  if (prevHeightViewport) await page.setViewportSize(prevHeightViewport);

  // 3. ActionMenu uses unified data-tooltip, geometry-verified transformOrigin (above + below + edge clamp), and closes on window blur.
  const more = page.locator('.game-detail .apply-bar').getByRole('button', { name: '更多操作' });
  assert.equal(await more.getAttribute('title'), null, 'ActionMenu trigger should use data-tooltip instead of native title');
  assert.ok(await more.getAttribute('data-tooltip'), 'ActionMenu trigger should expose data-tooltip');
  await more.click();
  await verifyPopupOriginGeometry(page, more, page.locator('.action-menu-items'), 14, 'above');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.action-menu-items')).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));

  // Verify ActionMenu downward placement in the Components toolbar + horizontal clamping near a tight viewport edge.
  const tabs = page.locator('.game-detail .tabs-capsule');
  await tabs.getByRole('tab', { name: '组件与版本', exact: true }).click();
  const compMore = page.locator('.game-tab-content .section-toolbar .action-menu > button').first();
  await expect(compMore).toBeVisible();
  await compMore.click();
  await verifyPopupOriginGeometry(page, compMore, page.locator('.game-tab-content .action-menu-items'), 14, 'below');
  await page.keyboard.press('Escape');
  await expect(page.locator('.game-tab-content .action-menu-items')).toHaveCount(0);

  // A narrow viewport alone still leaves this button inside the safe area.
  // Move its wrapper so the menu must shift at both edges. Keyboard activation
  // avoids pointer interception by the sidebar at the left test position.
  const beforeCompact = page.viewportSize();
  const popup = page.locator('.apply-bar .action-menu-items');
  await page.setViewportSize({ width: 780, height: 680 });
  try {
    for (const edge of ['left', 'right']) {
      const offset = await more.evaluate((el, side) =>
        (side === 'left' ? 80 : window.innerWidth - 2) - el.getBoundingClientRect().right, edge);
      const style = await page.addStyleTag({
        content: '.apply-bar .action-menu { transform: translateX(' + offset + 'px) !important; }',
      });
      try {
        await more.press('Enter');
        const meta = await verifyPopupOriginGeometry(page, more, popup, 14, 'above');
        const anchorRight = await more.evaluate(el => el.getBoundingClientRect().right);
        if (edge === 'left') {
          assert.ok(anchorRight - meta.width < 0, 'The unadjusted menu must overflow the left edge');
          assert.ok(Math.abs(meta.left - 12) <= 1, 'Expected a 12px left inset after clamping');
        } else {
          assert.ok(anchorRight > meta.viewportWidth - 12, 'The unadjusted menu must enter the right gutter');
          assert.ok(Math.abs(meta.viewportWidth - meta.right - 12) <= 1, 'Expected a 12px right inset after clamping');
        }
        await page.keyboard.press('Escape');
        await expect(popup).toHaveCount(0);
      } finally {
        await style.evaluate(el => el.remove());
      }
    }
  } finally {
    if (beforeCompact) await page.setViewportSize(beforeCompact);
  }
  await tabs.getByRole('tab', { name: '画质与补帧', exact: true }).click();

  // 4. RuntimePanel preserves module filter state across tab switches within the same game.
  await page.evaluate(() => window.qa.setRuntimeOverride({
    ok: true,
    checkedAt: Date.now(),
    processState: 'running',
    process: { pid: 4242, exe: 'C:\\Games\\Alpha\\Alpha.exe', startedAt: new Date(Date.now() - 5000).toISOString() },
    nr: { state: 'idle' },
    mfg: { state: 'idle' },
    modules: [
      { name: 'nvngx_dlss.dll', path: 'C:\\Games\\Alpha\\nvngx_dlss.dll' },
      { name: 'kernel32.dll', path: 'C:\\Windows\\System32\\kernel32.dll' },
    ],
  }));
  await tabs.getByRole('tab', { name: '运行诊断', exact: true }).click();
  await expect(page.locator('[data-runtime-ready]')).toBeVisible();
  const modulesDetails = page.locator('.runtime-modules-details');
  await modulesDetails.locator('summary').click();
  await modulesDetails.getByRole('searchbox', { name: '筛选已加载模块' }).fill('dlss');
  await modulesDetails.getByRole('button', { name: '仅看图形与注入模块' }).click();
  await expect(modulesDetails.getByRole('button', { name: '仅看图形与注入模块' })).toHaveAttribute('aria-pressed', 'true');
  await tabs.getByRole('tab', { name: '画质与补帧', exact: true }).click();
  await tabs.getByRole('tab', { name: '运行诊断', exact: true }).click();
  await expect(page.locator('[data-runtime-ready]')).toBeVisible();
  await modulesDetails.locator('summary').click();
  await expect(modulesDetails.getByRole('searchbox', { name: '筛选已加载模块' })).toHaveValue('dlss');
  await expect(modulesDetails.getByRole('button', { name: '仅看图形与注入模块' })).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => window.qa.setRuntimeOverride(null));
  await tabs.getByRole('tab', { name: '画质与补帧', exact: true }).click();

  // 5. Narrow viewport (960px) at 18px font scale avoids horizontal document overflow.
  const prevViewport = page.viewportSize();
  await page.setViewportSize({ width: 960, height: 720 });
  const overflow = await page.evaluate(() => {
    const prev = document.documentElement.style.fontSize;
    document.documentElement.style.fontSize = '18px';
    const delta = document.documentElement.scrollWidth - window.innerWidth;
    document.documentElement.style.fontSize = prev;
    return delta;
  });
  if (prevViewport) await page.setViewportSize(prevViewport);
  assert.ok(overflow <= 1, 'Unexpected horizontal overflow at 960px/18px: ' + overflow);

  // 6. Home empty search provides status feedback + clear/refocus, and a guaranteed non-truncated GameCard avoids native cover titles.
  const favBtn = page.locator('.game-detail .favorite-button');
  const wasFav = await favBtn.getAttribute('aria-pressed') === 'true';
  if (!wasFav) {
    await favBtn.click();
    await expect(favBtn).toHaveAttribute('aria-pressed', 'true');
  }
  const nav = page.getByRole('navigation');
  await nav.getByRole('button', { name: '首页', exact: true }).click();
  const homeSearch = page.locator('.home-tools').getByRole('searchbox', { name: '搜索游戏' });
  await homeSearch.fill('___no_match_xyz___');
  const emptyStatus = page.locator('.home-results-empty p[role="status"]');
  await expect(emptyStatus).toHaveText('没有匹配的游戏');
  await page.locator('.home-results-empty').getByRole('button', { name: '清除搜索', exact: true }).click();
  await expect(homeSearch).toHaveValue('');
  await expect(homeSearch).toBeFocused();
  const cardMain = page.locator('.home-game-card .card-main').first();
  assert.ok(await cardMain.count() >= 1, 'Expected at least one favorite GameCard on Home for non-truncated title check');
  await cardMain.hover();
  const cardClip = await cardMain.evaluate(el => {
    const label = el.querySelector('.card-title');
    const clipped = Boolean(label && (label.scrollWidth > label.clientWidth + 1 || label.scrollHeight > label.clientHeight + 1));
    return { clipped, hasTitle: el.hasAttribute('title'), text: label?.textContent || '' };
  });
  assert.equal(cardClip.clipped, false, 'Expected an unclipped favorite GameCard title sample, got clipped: ' + cardClip.text);
  assert.equal(cardClip.hasTitle, false, 'Non-truncated GameCard should not attach native title over artwork');
  await nav.getByRole('button', { name: '游戏', exact: true }).click();
  if (!wasFav) {
    await favBtn.click();
    await expect(favBtn).toHaveAttribute('aria-pressed', 'false');
    for (const closeBtn of await page.locator('.toast .toast-close').all()) {
      await closeBtn.click().catch(() => {});
    }
    await expect(page.locator('.toast')).toHaveCount(0);
  }
  console.log('Interaction polish passed: detail-scroll guard, origin-aware Select & ActionMenu geometry, runtime filter persistence, narrow 18px fit, home empty-search & GameCard.');
}

async function checkTooltipAndToastClock(page) {
  const nav = page.getByRole('navigation');
  await nav.getByRole('button', { name: '游戏', exact: true }).click();
  const copy = page.getByRole('button', { name: '复制游戏目录', exact: true });
  const star = page.locator('.game-detail .favorite-button');
  const starLabel = await star.getAttribute('aria-label');
  const tip = page.locator('#control-tooltip:popover-open');
  const scroll = page.locator('.game-detail .detail-scroll');

  await page.mouse.move(1, 1);
  await expect(tip).toHaveCount(0);

  const clockBase = Date.now() + 60_000;
  await page.clock.install({ time: clockBase });
  await page.clock.pauseAt(clockBase + 5_000);

  // 1. Tooltip cold-start delay (420ms) must NOT open early (at 200ms), then opens after 420ms.
  await copy.hover();
  await page.clock.runFor(200);
  assert.equal(await tip.count(), 0, 'Tooltip opened before 420ms cold-start delay (at 200ms)');
  await page.clock.runFor(260);
  await expect(tip).toHaveText('复制路径');

  // 2. Adjacent button inside 400ms warm window opens quickly (at 60ms).
  await star.hover();
  await page.clock.runFor(60);
  await expect(tip).toHaveText(starLabel);

  // 3. Escape resets warmup -> next hover must obey full cold-start delay again.
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);
  await page.mouse.move(1, 1);
  await copy.hover();
  await page.clock.runFor(200);
  assert.equal(await tip.count(), 0, 'Tooltip did not restore cold-start delay after Escape');
  await page.clock.runFor(260);
  await expect(tip).toHaveText('复制路径');

  // 4. Pointerdown (click) resets warmup -> next hover must obey cold-start delay.
  await page.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })));
  await expect(tip).toHaveCount(0);
  await star.hover();
  await page.clock.runFor(200);
  assert.equal(await tip.count(), 0, 'Tooltip did not restore cold-start delay after pointerdown');
  await page.clock.runFor(260);
  await expect(tip).toHaveText(starLabel);

  // 5. Scroll resets warmup -> next hover must obey cold-start delay.
  await scroll.evaluate(el => { el.scrollTop = 24; el.dispatchEvent(new Event('scroll')); el.scrollTop = 0; });
  await expect(tip).toHaveCount(0);
  await copy.hover();
  await page.clock.runFor(200);
  assert.equal(await tip.count(), 0, 'Tooltip did not restore cold-start delay after scroll');
  await page.clock.runFor(260);
  await expect(tip).toHaveText('复制路径');

  // 6. Window blur resets warmup -> next hover must obey cold-start delay.
  await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
  await expect(tip).toHaveCount(0);
  await star.hover();
  await page.clock.runFor(200);
  assert.equal(await tip.count(), 0, 'Tooltip did not restore cold-start delay after blur');
  await page.clock.runFor(260);
  await expect(tip).toHaveText(starLabel);

  // 7. Leaving for >400ms expires warmup -> next hover must obey cold-start delay.
  await page.mouse.move(1, 1);
  await expect(tip).toHaveCount(0);
  await page.clock.runFor(460);
  await copy.hover();
  await page.clock.runFor(200);
  assert.equal(await tip.count(), 0, 'Tooltip did not expire warmup window after 460ms');
  await page.clock.runFor(260);
  await expect(tip).toHaveText('复制路径');
  await page.mouse.move(1, 1);
  await expect(tip).toHaveCount(0);

  // 8. Toast partial-consume + blur > full duration + resume strictly on remaining time (catches full-duration reset!).
  const activeToast = page.locator('.toast-ok:not([inert])').filter({ hasText: '已复制路径' });
  const allToast = page.locator('.toast-ok').filter({ hasText: '已复制路径' });
  await copy.click();
  await expect(activeToast).toBeVisible();
  await page.clock.runFor(2200); // ~1640ms remaining of 3840ms
  assert.equal(await activeToast.count(), 1, 'Toast expired prematurely at 2200ms');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.clock.runFor(5000); // exceeds full 4000ms while blurred
  assert.equal(await activeToast.count(), 1, 'Toast did not pause while window was blurred');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.clock.runFor(1200);
  assert.equal(await activeToast.count(), 1, 'Toast disappeared before remaining duration (~1640ms) elapsed');
  await page.clock.runFor(800); // 2000ms after focus (>1640ms remaining, <<3840ms full duration)
  assert.equal(await activeToast.count(), 0, 'Toast reset full duration instead of resuming remaining time after blur/focus');
  await expect(allToast).toHaveCount(0);

  // 9. Toast minimum 1500ms floor when remaining time drops below 1500ms.
  await copy.click();
  await expect(activeToast).toBeVisible();
  await page.clock.runFor(3400); // ~440ms remaining (<1500ms floor)
  assert.equal(await activeToast.count(), 1);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.clock.runFor(1000);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.clock.runFor(1100); // >440ms raw remaining, <1500ms floor
  assert.equal(await activeToast.count(), 1, 'Toast did not enforce 1500ms minimum resume floor');
  await page.clock.runFor(600); // 1700ms after focus (>1500ms floor)
  assert.equal(await activeToast.count(), 0, 'Toast did not dismiss after 1500ms floor elapsed');
  await expect(allToast).toHaveCount(0);

  // 10. Toast hover + blur overlap: stays paused until BOTH hover and blur clear, then finishes remaining time.
  await copy.click();
  await expect(activeToast).toBeVisible();
  await page.clock.runFor(1000); // ~2840ms remaining
  await activeToast.hover();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.mouse.move(1, 1); // unhover while still blurred
  await page.clock.runFor(5000);
  assert.equal(await activeToast.count(), 1, 'Toast closed while still blurred after unhover');
  await activeToast.hover(); // hover again before focus returns
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.clock.runFor(5000);
  assert.equal(await activeToast.count(), 1, 'Toast closed while still hovered after focus');
  await page.mouse.move(1, 1); // both cleared -> ~2840ms remaining
  await page.clock.runFor(2200);
  assert.equal(await activeToast.count(), 1, 'Toast expired too early after hover+blur release');
  await page.clock.runFor(900); // 3100ms > 2840ms remaining
  assert.equal(await activeToast.count(), 0, 'Toast did not dismiss on remaining time after hover+blur release');
  await expect(allToast).toHaveCount(0);

  console.log('Deterministic clock checks passed: tooltip cold/warm/resets and toast remaining/floor/overlap.');
}

async function checkPress(page) {
  const strip = page.locator('.game-detail .tabs-capsule'), face = strip.locator('.sliding-pill');
  await settle(face);
  const size = () => face.evaluate(el => {
    const rect = el.getBoundingClientRect(), track = el.parentElement;
    return {w:rect.width, h:rect.height, overflow:track.scrollWidth-track.clientWidth};
  });
  const initial = await size();
  await page.mouse.move(...await center(face));
  await page.mouse.down();
  await expect(face).toHaveAttribute('data-pressed','');
  await settle(face);
  const held = await size();
  assert.ok(held.w > initial.w && held.h > initial.h && !held.overflow, JSON.stringify({initial,held}));
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(face).not.toHaveAttribute('data-pressed','');
  await settle(face);
  assert.deepEqual(await size(), initial);
}

// Use the fixture's local mock receipt. The two read phases are independently
// gated so a regression can't hide behind a fast machine or a long animation.
async function checkRefresh(page) {
  const editor = page.locator('.game-detail-body');
  const verify = editor.locator('.deployment-verification');
  const footer = page.locator('.apply-bar');
  const panel = editor.locator('.game-tab-content');
  const setup = panel.locator('.game-setup');
  await expect(verify).toBeVisible();
  await expect(setup).toBeVisible();
  // Fractional footer positions with a backdrop filter on the content layer
  // can soften all glyphs. Keep the actual text outside of that GPU layer.
  await expect(footer).toHaveCSS('backdrop-filter','none');
  const hasGlass = await footer.evaluate(el =>
    !matchMedia('(prefers-reduced-transparency: no-preference) and (forced-colors: none)').matches ||
    getComputedStyle(el,'::after').backdropFilter.includes('blur('));
  assert.ok(hasGlass, 'Apply bar retains its glass background');
  const geometry = () => page.evaluate(() => ['.tabs-capsule','.apply-bar','.apply-target','.game-setup'].map(name => {
    const { x, y, height } = document.querySelector('.game-detail ' + name).getBoundingClientRect();
    return [x, y, height].map(Math.round);
  }));
  const refresh = async () => {
    const rescan = page.getByRole('button', {name:'重新检测文件',exact:true});
    if (!await rescan.isVisible()) await footer.getByRole('button',{name:'更多操作'}).click();
    await rescan.click();
  };
  const previous = await geometry();
  for (const phase of ['details','status']) {
    await page.evaluate(key => window.qa.holdGameRead(key), phase);
    await refresh();
    await expect(panel).toHaveAttribute('aria-busy','true');
    await expect(verify).toHaveAttribute('inert','');
    await expect(setup.locator('fieldset').first()).toHaveJSProperty('disabled', true);
    await expect(panel).toHaveJSProperty('inert', true);
    await expect(editor.locator('.launch-button').first()).toBeDisabled();
    await expect(panel.locator('.skeleton')).toHaveCount(0);
    assert.deepEqual(await geometry(), previous, 'No layout jump while waiting for ' + phase);
    await page.evaluate(key => window.qa.finishGameRead(key), phase);
    await expect(panel).toHaveAttribute('aria-busy','false');
    await expect(verify).not.toHaveAttribute('inert','');
    await expect(setup.locator('fieldset').first()).toHaveJSProperty('disabled', false);
    await expect(panel).toHaveJSProperty('inert', false);
    assert.deepEqual(await geometry(), previous, 'No layout jump after ' + phase);
  }
  await page.evaluate(() => window.qa.holdGameRead('details'));
  await refresh();
  await expect(panel).toHaveAttribute('aria-busy','true');
  await page.evaluate(() => window.qa.finishGameRead('details','Fixture read failed'));
  const error = panel.getByRole('alert').filter({hasText:'Fixture read failed'});
  await expect(error).toBeVisible();
  await expect(verify).toHaveCount(0);
  await expect(setup).toHaveCount(0);
  await error.getByRole('button',{name:'重试'}).click();
  await expect(setup).toBeVisible();
  await expect(verify).toBeVisible();
  await expect(error).toHaveCount(0);
  console.log('Same-game refresh preserves geometry, locks stale edits and recovers from errors.');

  // Switching to Components & Versions keeps cached geometry steady during
  // background revalidation without flashing empty space, jumping restore-row,
  // or dimming buttons while preserving disabled guards and error recovery.
  const componentsTab = editor.getByRole('tab', { name: '组件与版本', exact: true });
  const graphicsTab = editor.getByRole('tab', { name: '画质与补帧', exact: true });
  await page.evaluate(() => {
    window.qa.setInventoryRows([
      { name: 'nvngx_dlss.dll', rel: 'nvngx_dlss.dll', present: true, selectionTarget: true, bitness: 64, version: '3.6.0.0', sha256: '1'.repeat(64) },
    ]);
    window.qa.setComponentSelection('D:\\QA\\Game', { 'dlss-sr': 'qa-sr' });
  });
  await componentsTab.click();
  const table = panel.locator('.installed-files-table');
  const restoreRow = panel.locator('.restore-row');
  const versionLink = panel.locator('.file-version-link').first();
  const previewBtn = footer.getByRole('button', { name: '预览版本变更', exact: true });
  await expect(table).toBeVisible();
  await expect(restoreRow).toBeVisible();
  await expect(versionLink).toBeEnabled();
  await expect(previewBtn).toBeEnabled();
  await page.waitForTimeout(180);
  const compGeometry = () => page.evaluate(() => ['.section-toolbar h2', '.installed-files-table', '.restore-row'].map(sel => {
    const { x, y, height } = document.querySelector('.game-detail .game-tab-content ' + sel).getBoundingClientRect();
    return [x, y, height].map(Math.round);
  }));
  const steadyGeometry = await compGeometry();

  await graphicsTab.click();
  await expect(setup).toBeVisible();
  await page.evaluate(() => window.qa.holdGameRead('components'));
  await componentsTab.click();
  await expect(table).toBeVisible();
  await expect(restoreRow).toBeVisible();
  await expect(panel.locator('.skeleton')).toHaveCount(0);
  await expect(panel.locator('.file-context')).not.toContainText('正在读取');
  await expect(versionLink).toBeDisabled();
  await expect(previewBtn).toBeDisabled();
  await expect(versionLink).toHaveCSS('opacity', '1');
  await expect(previewBtn).toHaveCSS('opacity', '1');
  await page.waitForTimeout(180);
  assert.deepEqual(await compGeometry(), steadyGeometry, 'Cached Components tab must not jump while revalidating');
  await page.evaluate(() => window.qa.finishGameRead('components'));
  await expect(versionLink).toBeEnabled();
  await expect(previewBtn).toBeEnabled();
  assert.deepEqual(await compGeometry(), steadyGeometry, 'Components tab geometry must stay steady after revalidation');

  // Error clears stale cache, and a subsequent cold read waits 120ms before
  // revealing skeleton + restore-row together so restore-row never jumps at y=0.
  await graphicsTab.click();
  await page.evaluate(() => window.qa.holdGameRead('components'));
  await componentsTab.click();
  await page.evaluate(() => window.qa.finishGameRead('components', 'Components read failed'));
  const compError = panel.locator('.error').filter({ hasText: 'Components read failed' });
  await expect(compError).toBeVisible();
  await expect(restoreRow).toBeVisible();
  const coldImmediate = await page.evaluate(async () => {
    window.qa.holdGameRead('components');
    document.querySelector('.game-detail .game-tab-content .error button').click();
    await new Promise(requestAnimationFrame);
    return {
      restoreRows: document.querySelectorAll('.game-detail .game-tab-content .restore-row').length,
      skeletons: document.querySelectorAll('.game-detail .game-tab-content .skeleton').length,
    };
  });
  assert.deepEqual(coldImmediate, { restoreRows: 0, skeletons: 0 }, 'Cold read must not flash restore-row alone before loading grace period');
  await expect(panel.locator('.skeleton').first()).toBeVisible();
  await expect(restoreRow).toBeVisible();
  await page.evaluate(() => window.qa.finishGameRead('components'));
  await expect(table).toBeVisible();
  await graphicsTab.click();
  await expect(setup).toBeVisible();
  console.log('Components tab switch preserves cached geometry without flashing.');
}

async function checkBackground(page) {
  const strip = page.locator('.game-detail .tabs-capsule');
  const face = strip.locator('.sliding-pill');
  await expect(page.locator('html')).not.toHaveAttribute('data-background');
  await strip.getByRole('tab',{name:'运行诊断',exact:true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-game-running','');
  await strip.getByRole('tab',{name:'画质与补帧',exact:true}).click();
  await settle(face);
  const reads = await page.evaluate(() => window.qa.audit().runtimeReads);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(page.locator('html')).toHaveAttribute('data-background','game');
  await expect(face).toHaveCSS('transition-duration','0s');
  await expect(page.locator('.liquid-canvas,.switch-lens')).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.qa.audit().runtimeReads),reads);
  const resume = await page.evaluate(() => {
    const slot = document.querySelector('.page-slot:not([hidden])');
    const strip = slot.querySelector('.game-detail .tabs-capsule');
    const top = strip.getBoundingClientRect().top;
    window.dispatchEvent(new Event('focus'));
    const shift = Math.abs(strip.getBoundingClientRect().top - top);
    const replay = [slot, ...slot.querySelectorAll('.game-setup-panel,.tab-panel-body')].some(el =>
      el.getAnimations().some(a => a instanceof CSSAnimation || a.transitionProperty === 'transform'));
    return {shift,replay};
  });
  assert.ok(resume.shift < .1 && !resume.replay, 'Focus must not replay page or tab entry '+JSON.stringify(resume));
  await expect(page.locator('html')).not.toHaveAttribute('data-background');
  await expect(face).not.toHaveCSS('transition-duration','0s');
}

// Count the same window-level event types before and after context loss,
// outside any active drag. Other controls keep their own subscriptions.
async function windowInputs(page) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const {result:{objectId}} = await cdp.send('Runtime.evaluate', {expression:'window'});
    const {listeners} = await cdp.send('DOMDebugger.getEventListeners', {objectId, depth:0});
    await cdp.send('Runtime.releaseObject', {objectId});
    return Object.fromEntries(['pointerdown','pointermove','pointerup','pointercancel','keyup','resize']
      .map(type => [type, listeners.filter(l => l.type === type).length]));
  } finally { await cdp.detach(); }
}

async function checkFallback(page) {
  const strip = page.locator('.game-detail .tabs-capsule');
  const face = strip.locator('.sliding-pill');
  const radios = strip.getByRole('tab');
  await settle(face);
  const a = await center(radios.first()), b = await center(radios.nth(1));
  const session = await page.context().newCDPSession(page);
  const media = features => session.send('Emulation.setEmulatedMedia', {features});
  try {
    for (const [name,value] of [['prefers-reduced-transparency','reduce'],['forced-colors','active']]) {
      await media([{name, value}]);
      assert.ok(await page.evaluate(query => matchMedia(query).matches, '('+name+': '+value+')'));
      await page.mouse.move(...a);
      await page.mouse.down();
      await page.mouse.move(...b, {steps:3});
      await expect(strip).toHaveAttribute('data-dragging','');
      await expect(strip.locator('.selection-lens')).toHaveCount(0);
      if (name === 'forced-colors') await expect(face).toHaveCSS('transition-duration','0s');
      await expect(strip).toHaveCSS('backdrop-filter', 'none');
      await page.keyboard.press('Escape');
      await page.mouse.up();
      await expect(radios.first()).toHaveAttribute('aria-selected','true');
      await settle(face);
    }
  } finally {
    await media([]);
    await session.detach();
  }
  await page.emulateMedia({reducedMotion:'no-preference'});
  const before = await windowInputs(page);
  await page.mouse.move(...a);
  await page.mouse.down();
  await page.mouse.move(...b,{steps:5});
  const lens = strip.locator('.selection-lens');
  const accelerated = await page.evaluate(() => window.motionQA.webgl);
  if (accelerated) await expect(lens).toHaveCount(1);
  const losses = await page.evaluate(() => {
    let count = 0;
    for (const context of window.motionQA.contexts) {
      const ext = context.getExtension('WEBGL_lose_context');
      if (ext) { ext.loseContext(); count++; }
    }
    return count;
  });
  if (losses) await expect(lens).toHaveCount(0);
  await page.mouse.up();
  await expect(radios.nth(1)).toHaveAttribute('aria-selected','true');
  await settle(face);
  await radios.first().click();
  await settle(face);
  await expect(radios.first()).toHaveAttribute('aria-selected','true');
  const point = await center(face);
  assert.ok(Math.hypot(point[0]-a[0],point[1]-a[1]) < 1, 'CSS selection survived context loss');
  if (losses) {
    const after = await windowInputs(page);
    for (const type of Object.keys(before)) {
      assert.ok(after[type] < before[type], 'Dead renderer still handles '+type+' '+JSON.stringify({before,after}));
    }
    console.log('Window input listeners released after context loss.');
  }
  console.log('Reduced transparency, forced colors and context loss checked. Contexts dropped:', losses);
}

async function checkThemeChanges(page) {
  const field = page.getByRole('combobox', {name:'主题', exact:true});
  const root = page.locator('html');
  const saved = () => page.evaluate(() => localStorage.getItem('neuralframe.theme'));
  const pick = async key => {
    await field.press(key);
    await field.press('Enter');
  };
  await expect(root).toHaveAttribute('data-theme','dark');
  // Delay the first save until the user has already reversed the choice.
  await page.evaluate(() => window.qa.holdThemeSave('light'));
  await pick('Home');
  await expect(field).toHaveText('浅色');
  await pick('End');
  await expect(field).toHaveText('深色');
  await expect.poll(() => page.evaluate(() => window.qa.audit().themeWrites)).toEqual(['light','dark']);
  await page.evaluate(() => window.qa.finishThemeSave('light'));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(root).toHaveAttribute('data-theme','dark');
  assert.equal(await saved(),'dark');

  // A failed save restores both the selection and the last confirmed surface.
  await page.evaluate(() => window.qa.holdThemeSave('light'));
  await pick('Home');
  await expect(field).toHaveText('浅色');
  await page.evaluate(() => window.qa.finishThemeSave('light','Fixture theme save failed'));
  const error = page.locator('.toast-error').filter({hasText:'Fixture theme save failed'});
  await expect(error).toBeVisible();
  await expect(field).toHaveText('深色');
  await expect(root).toHaveAttribute('data-theme','dark');
  assert.equal(await saved(),'dark');
  await error.locator('.toast-close').click();
  await expect(error).toHaveCount(0);
  console.log('Rapid theme reversal and save failure checked.');
}

async function run() {
  const {app, close} = await launchFixture();
  try {
    const page = await app.firstWindow(), errors = [];
    const { motion: output } = qaOutput();
    if (output) fs.mkdirSync(output, {recursive:true});
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', entry => { if (entry.type() === 'error') errors.push(entry.text()); });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
    await page.addInitScript(() => {
      const actual = HTMLCanvasElement.prototype.getContext;
      const qa = window.motionQA = { webgl:false, contexts:new Set(), defer:false, polls:0, early:false, ready:0 };
      document.addEventListener('neuralframe-glass-ready', () => { qa.ready++; });
      HTMLCanvasElement.prototype.getContext = function(type, ...args) {
        const context = actual.call(this, type, ...args);
        if (context && type.startsWith('webgl') && !qa.contexts.has(context)) {
          qa.webgl = true;
          qa.contexts.add(context);
          const parallel = context.getExtension('KHR_parallel_shader_compile');
          if (parallel && qa.defer) {
            qa.parallel = true;
            const parameter = context.getProgramParameter.bind(context);
            context.getProgramParameter = (program, key) => {
              if (key === parallel.COMPLETION_STATUS_KHR && qa.defer) {
                qa.polls++;
                return false;
              }
              if (key === context.LINK_STATUS && qa.defer) qa.early = true;
              return parameter(program, key);
            };
          }
        }
        return context;
      };
    });
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.setViewportSize({width:960,height:680});
    await page.evaluate(() => localStorage.setItem('neuralframe.motionQuality', 'invalid'));
    await page.reload();
    const root = page.locator('html'), nav = page.getByRole('navigation');
    const go = name => nav.getByRole('button', {name, exact:true}).click();
    async function appearance() {
      await go('设置');
      await page.getByRole('tab', {name:'界面外观', exact:true}).click();
    }
    async function choose(name, option) {
      await page.getByRole('combobox', {name, exact:true}).click();
      await page.getByRole('option', {name:option, exact:true}).click();
    }
    await expect(root).toHaveAttribute('data-motion','balanced');
    await expect(page.locator('vite-error-overlay')).toHaveCount(0);
    await page.evaluate(() => { window.motionQA.defer = true; });
    await checkInterruption(page);
    await checkColdLink(page);
    await page.setViewportSize({width:1280,height:900});
    await page.evaluate(async () => {
      const dir = 'D:\\QA\\Game';
      await window.lab.install(dir,dir+'\\game.exe','native','auto','route-plan');
      window.qa.setReceiptExe('game.exe');
    });
    await appearance();
    await checkThemeChanges(page);
    for (const [theme, label, mode, quality] of [['dark','深色','balanced','平衡动效'],['light','浅色','full','完整动效']]) {
      await appearance();
      await choose('主题', label);
      await expect(root).toHaveAttribute('data-theme',theme);
      await choose('界面动效', quality);
      await expect(root).toHaveAttribute('data-motion',mode);
      await go('游戏');
      await verifyTone(app, page, theme, output);
      await checkPress(page);
      if (theme === 'dark') { await checkDelayedScroll(page); await checkHints(page); await checkRefresh(page); await checkInteractionPolish(page); }
    }
    await checkBackground(page);
    await checkFallback(page);
    await appearance();
    await choose('界面动效','精简动效');
    await expect(root).toHaveAttribute('data-motion','reduced');
    await page.reload();
    await expect(root).toHaveAttribute('data-motion','reduced');
    await go('游戏');
    const strip = page.locator('.game-detail .tabs-capsule');
    const radios = strip.getByRole('tab');
    await expect(strip).toHaveAttribute('data-pill-ready','true');
    const a = await center(radios.first()), b = await center(radios.nth(1));
    await page.mouse.move(...a);
    await page.mouse.down();
    await page.mouse.move(...b, {steps:6});
    await expect(strip).toHaveAttribute('data-dragging','');
    await expect(page.locator('.liquid-canvas, .switch-lens')).toHaveCount(0);
    await page.mouse.up();
    await expect(radios.nth(1)).toHaveAttribute('aria-selected','true');
    await expect(strip.locator('.sliding-pill')).toHaveCSS('transition-duration', '0s');
    assert.equal(await page.evaluate(() => window.motionQA.webgl), false);
    await appearance();
    await choose('界面动效','完整动效');
    await page.emulateMedia({reducedMotion:'reduce'});
    await go('组件');
    const categories = page.locator('.component-category-segments');
    const next = categories.locator('button[aria-checked=false]').first();
    await next.click();
    await expect(categories.locator('.segment-thumb')).toHaveCSS('transition-duration', '0s');
    await expect(page.locator('.liquid-canvas, .switch-lens')).toHaveCount(0);
    const cache = page.getByRole('button',{name:'缓存管理',exact:true});
    await cache.click();
    const dialog = page.getByRole('dialog',{name:'组件缓存管理'});
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveCSS('transition-duration','0s');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(cache).toBeFocused();
    // Close the dialog while its fixed-position list is still fading out.
    // An exiting transform must not turn the list into scrollable dialog content.
    await page.emulateMedia({reducedMotion:'no-preference'});
    await cache.click();
    await dialog.getByRole('combobox',{name:'闲置时间',exact:true}).click();
    await expect(dialog.getByRole('listbox')).toBeVisible();
    const sizes = await dialog.evaluateHandle(el => {
      const samples = new Set();
      const sample = () => {
        if (!el.isConnected || !el.open) return;
        samples.add([el.offsetHeight, el.clientWidth, el.clientHeight].join('/'));
        requestAnimationFrame(sample);
      };
      sample();
      return samples;
    });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    const dimensions = await sizes.evaluate(samples => Array.from(samples));
    await sizes.dispose();
    assert.equal(dimensions.length,1,'Dialog changed size on double Escape: '+dimensions.join(', '));
    await expect(cache).toBeFocused();
    console.log('Menu and dialog exit without a scrollbar jump.');
    // A hidden page measures zero pixels. It must not start its first visible
    // frame in compact mode when there is room for all the preset actions.
    const games = nav.getByRole('button', {name:'游戏',exact:true});
    for (const width of [1280,960,1280]) {
      await page.setViewportSize({width,height:720});
      const states = await games.evaluate(async button => {
        button.click();
        const visible = [];
        for (let i = 0; i < 10; i++) {
          await new Promise(requestAnimationFrame);
          const bar = document.querySelector('.game-detail .apply-bar');
          if (bar?.clientWidth) visible.push(bar.hasAttribute('data-compact'));
        }
        return [...new Set(visible)];
      });
      assert.deepEqual(states,[width === 960],'Unexpected footer layout at '+width+'px');
      await go('组件');
      await expect(cache).toBeVisible();
    }
    console.log('Footer controls stable after resizing the hidden game page.');
    await checkTooltipAndToastClock(page);
    assert.deepEqual(errors, []);
    console.log('Motion passed: cancellation and re-grab, composited face and glyphs, quality persistence, system override, dialog focus.');
  } finally { await close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
