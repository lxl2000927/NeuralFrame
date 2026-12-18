const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { expect } = require('@playwright/test');
const { launchFixture } = require('../test/fixtures/launch-electron.cjs');
const { qaOutput } = require('../test/fixtures/qa-output.cjs');
const { buttonContrast, captureSurface } = require('./qa-surface-motion.cjs');
const verifyNavigationDrag = require('./qa-navigation-drag.cjs');

// Optional local measurement from the same Windows per-engine counters used
// by Task Manager. Restrict the sample to this fixture's own GPU process.
async function measureWindowsGpu(app) {
  const pid = await app.evaluate(({app}) => app.getAppMetrics().find(p => p.type === 'GPU')?.pid);
  if (!Number.isSafeInteger(pid)) return null;
  const { execFile } = require('node:child_process');
  const { promisify } = require('node:util');
  const script = `$ErrorActionPreference='Stop'
    1..3 | ForEach-Object {
      $rows = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Filter "Name LIKE 'pid_${pid}_%'" | Where-Object { $_.Name.StartsWith('pid_${pid}_') })
      if ($rows.Count) { ($rows | Measure-Object -Property UtilizationPercentage -Maximum).Maximum }
      Start-Sleep -Milliseconds 1050
    }`;
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile','-NonInteractive','-Command',script], {windowsHide:true, timeout:20000});
  return stdout.trim() ? stdout.trim().split(/\s+/).map(Number) : null;
}

// Count requests before application startup, including unsuccessful ones. Measuring
// with a timer keeps the probe itself out of the renderer's animation frame count.
function installProbe(block) {
  const stats = window.glassQA = { requests: 0, contexts: 0, draws: 0, frames: 0 };
  const context = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function(kind, ...args) {
    if (!['webgl2', 'webgl', 'experimental-webgl'].includes(kind)) return context.call(this, kind, ...args);
    stats.requests++;
    const gl = block ? null : context.call(this, kind, ...args);
    if (gl) {
      stats.contexts++;
      const draw = gl.drawArrays.bind(gl);
      gl.drawArrays = (...args) => { stats.draws++; return draw(...args); };
    }
    return gl;
  };
  const frame = window.requestAnimationFrame;
  window.requestAnimationFrame = cb => { stats.frames++; return frame.call(window, cb); };
}

function readFace(el, pseudo) {
  const css = getComputedStyle(el, pseudo);
  return { image:css.backgroundImage, shadow:css.boxShadow, opacity:css.opacity };
}

async function checkButtonRelease(page, button) {
  await page.mouse.move(1, 1);
  const rest = await button.evaluate(readFace);
  assert.notEqual(rest.image, 'none', 'The resting button has a glass face before its first press');
  await button.hover();
  await page.mouse.down();
  const lens = button.locator('canvas.liquid-canvas');
  await expect(lens).toHaveCSS('opacity', '1');
  const trace = await lens.evaluateHandle(canvas => {
    const samples = [];
    const observer = new MutationObserver(() => samples.push(Number(canvas.style.opacity)));
    observer.observe(canvas, {attributes:true, attributeFilter:['style']});
    return { finish() { observer.disconnect(); return {samples, end:Number(canvas.style.opacity)}; } };
  });
  // Release outside the button to leave its dialog closed.
  await page.mouse.move(1, 1);
  await page.mouse.up();
  await expect(lens).toHaveCount(0);
  const { samples, end } = await trace.evaluate(t => t.finish());
  await trace.dispose();
  assert.ok(samples.some(alpha => alpha > 0 && alpha < 1), 'The live reflection fades during release');
  assert.equal(end, 0, 'The last frame is transparent before the lens is retired');
  assert.deepEqual(await button.evaluate(readFace), rest, 'Release retains the resting glass material');
}

async function checkSelectionFace(track, selector, pseudo, next) {
  const pill = track.locator(selector);
  await expect(pill).not.toHaveAttribute('data-glass-drawn', '');
  const rest = await pill.evaluate(readFace, pseudo);
  assert.notEqual(rest.image, 'none');
  await next.click();
  await expect(pill).toHaveAttribute('data-glass-drawn', '');
  assert.deepEqual(await pill.evaluate(readFace, pseudo), rest, 'The selected face stays visible under the travelling lens');
  const aligned = await pill.evaluate(async (el, pseudo) => {
    const lens = el.parentElement.querySelector(':scope > canvas.liquid-canvas');
    if (!lens) return false;
    await Promise.allSettled(el.getAnimations().map(a => a.finished));
    await new Promise(requestAnimationFrame);
    const face = el.getBoundingClientRect(), draw = lens.getBoundingClientRect();
    const inset = pseudo ? parseFloat(getComputedStyle(el, pseudo).left) : 0;
    return Math.abs(draw.left - face.left - inset) < 2 && Math.abs(draw.right - face.right + inset) < 2 &&
      Math.abs(draw.top - face.top - inset) < 2 && Math.abs(draw.bottom - face.bottom + inset) < 2;
  }, pseudo);
  assert.ok(aligned, 'The refraction lands on the same four edges as the resting face');
  await expect(pill).not.toHaveAttribute('data-glass-drawn', '');
  assert.deepEqual(await pill.evaluate(readFace, pseudo), rest);
}

async function checkShortSelect(page, name) {
  const trigger = page.getByRole('combobox', { name, exact:true });
  await trigger.click();
  const list = page.getByRole('listbox', { name });
  await list.evaluate(async el => { await Promise.allSettled(el.getAnimations().map(a => a.finished)); });
  const size = () => list.evaluate(el => {
    const style = getComputedStyle(el), box = el.getBoundingClientRect();
    const option = el.querySelector('[role=option]:last-child'), last = option.getBoundingClientRect();
    return {
      height: el.offsetHeight,
      horizontalBar: el.offsetHeight - el.clientHeight - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth),
      inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
      hittable: option.contains(document.elementFromPoint(last.x + last.width / 2, last.y + last.height / 2)),
    };
  });
  const opening = await size();
  assert.ok(opening.inside && opening.hittable && Math.abs(opening.horizontalBar) < 1.5, name + ' has no bottom scrollbar while the glass is active');
  await page.waitForTimeout(2200);
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  assert.deepEqual(await size(), opening, name + ' keeps the same bounds after the glass goes idle');
  await trigger.press('Escape');
}

async function checkScrollableSelect(page) {
  const trigger = page.getByRole('combobox', {name:'渲染 API', exact:true});
  await trigger.click();
  const list = page.getByRole('listbox', {name:'渲染 API'});
  await list.evaluate(async el => { await Promise.allSettled(el.getAnimations().map(a => a.finished)); });
  const viewport = list.locator('.select-options');
  const bar = await viewport.evaluate(el => {
    const box = el.getBoundingClientRect(), frame = el.parentElement.getBoundingClientRect();
    const width = el.offsetWidth - el.clientWidth;
    return { x:box.right - width / 2, y:box.top + 12, bottom:box.bottom - 12, width,
      inset: Math.min(frame.bottom - box.bottom, frame.right - box.right, box.top - frame.top),
      overflowY:el.scrollHeight - el.clientHeight, overflowX:el.scrollWidth - el.clientWidth };
  });
  assert.ok(bar.inset >= 5 && bar.overflowY > 0 && bar.overflowX === 0, 'The long list scrolls vertically inside its rounded frame');
  if (bar.width > 0) {
    await page.mouse.move(bar.x, bar.y);
    await page.mouse.down();
    await page.mouse.move(bar.x, bar.bottom, {steps:8});
    await page.mouse.up();
    await expect.poll(() => viewport.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    await expect(trigger).toBeFocused();
  }
  await trigger.press('End');
  const last = list.getByRole('option').last();
  await expect(last).toHaveAttribute('data-active','true');
  assert.ok(await last.evaluate(el => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }));
  await trigger.press('Home');
  await expect.poll(() => viewport.evaluate(el => el.scrollTop)).toBe(0);
  await trigger.press('Escape');
}

async function checkSwitchFlicks(page, toggle) {
  await toggle.scrollIntoViewIfNeeded();
  const cdp = await page.context().newCDPSession(page);
  try {
    const gesture = async (distance, seconds) => {
      await expect(toggle.locator('.switch-lens')).toHaveCount(0);
      await expect(toggle).toBeEnabled();
      const box = await toggle.locator('.liquid-thumb').boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      const start = Date.now() / 1000;
      const send = (type, offset, time, buttons) => cdp.send('Input.dispatchMouseEvent', {
        type, x:x + offset, y, timestamp:start + time, buttons,
        button:'left', clickCount:type === 'mouseMoved' ? 0 : 1,
      });
      await send('mousePressed', 0, 0, 1);
      await send('mouseMoved', distance, seconds * .8, 1);
      await send('mouseReleased', distance, seconds, 0);
    };
    const original = await toggle.getAttribute('aria-checked') === 'true';
    const distance = original ? -6 : 6;
    await gesture(distance, .24);
    await expect(toggle).toHaveAttribute('aria-checked', String(original));
    await gesture(distance, .025);
    await expect(toggle).toHaveAttribute('aria-checked', String(!original));
    await gesture(-distance, .025);
    await expect(toggle).toHaveAttribute('aria-checked', String(original));
    // Bursts from high-polling mice must not trigger repeated paints. Use a real
    // capture, then submit all samples in one task so no frame can split them.
    const interrupted = async (outside) => {
      await expect(toggle.locator('.switch-lens')).toHaveCount(0);
      const box = await toggle.locator('.liquid-thumb').boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await page.mouse.move(x,y);
      await toggle.evaluate(button => button.addEventListener('pointerdown',
        e => { button.dataset.qaPointer = String(e.pointerId); }, {once:true}));
      await page.mouse.down();
      const frames = await toggle.evaluate(async (button, { x, y, distance, outside }) => {
        const pointerId = Number(button.dataset.qaPointer);
        delete button.dataset.qaPointer;
        const values = [];
        const record = e => { if (e.detail) values.push(Number(button.style.getPropertyValue('--drag-fraction'))); };
        button.addEventListener('neuralframe-glass-drag', record);
        const send = (type,clientX) => button.dispatchEvent(new PointerEvent(type, {
          clientX,clientY:y,pointerId,pointerType:'mouse',buttons:type==='pointermove'?1:0,
          isPrimary:true,bubbles:true,button:0,
        }));
        for (let i=0;i<32;i++) send('pointermove', x + distance * (1+i/8));
        if (outside) send('pointerup',distance > 0 ? window.innerWidth + 1 : -1);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        button.removeEventListener('neuralframe-glass-drag', record);
        return values;
      }, { x,y,distance,outside });
      if (!outside) await page.keyboard.press('Escape');
      await page.mouse.up();
      await expect(toggle).toHaveAttribute('aria-checked',String(original));
      assert.deepEqual(frames, outside ? [] : [Number(!original)]);
      assert.ok(await toggle.evaluate(button => !button.hasAttribute('data-dragging') &&
        !button.style.getPropertyValue('--drag-fraction')));
    };
    await interrupted(false);
    await interrupted(true);
  } finally { await cdp.detach(); }
}

async function checkSliderInterruption(page, slider) {
  // Windows can cancel native range capture without a pointerup or a blur.
  // An unrelated release must not commit the abandoned preview.
  const state = () => slider.evaluate(input => [
    input.value, input.closest('.font-scale-control').querySelector('output').textContent,
    document.documentElement.style.getPropertyValue('--user-font-size'),
    localStorage.getItem('neuralframe.fontScale'),
  ]);
  const initial = ['14', '14px', '14px', '14'];
  const range = page.locator('.font-scale-control .slider-lens');
  for (const type of ['lostpointercapture', 'pointercancel', 'pointermove']) {
    await slider.hover();
    const press = await slider.evaluateHandle(input => {
      const gesture = { input };
      input.addEventListener('pointerdown', event => { gesture.id = event.pointerId; }, {once:true});
      return gesture;
    });
    await page.mouse.down();
    try {
      const box = await slider.boundingBox();
      await page.mouse.move(box.x + box.width - 3, box.y + box.height / 2, {steps:4});
      await expect.poll(state).toEqual(['18', '18px', '14px', '14']);
      const interrupt = offset => press.evaluate(({ input, id }, { type, offset }) => {
        if (id === undefined) throw Error('Missing slider press');
        input.dispatchEvent(new PointerEvent(type, {
          pointerId:id + offset, pointerType:'mouse', buttons:0, bubbles:true,
        }));
      }, {type, offset});
      await interrupt(1);
      await expect(slider).toHaveValue('18');
      await interrupt(0);
      await expect.poll(state, {message:'Discard the preview on ' + type}).toEqual(initial);
      await expect(range).toHaveCount(0);
    } finally {
      await press.dispose();
      await page.mouse.up();
    }
    await expect.poll(state, {message:'Do not save after ' + type}).toEqual(initial);
  }
}

async function run(mode, output) {
  const { app, close } = await launchFixture({ env: { NEURALFRAME_QA_SAFE_GRAPHICS: mode === 'safe' ? '1' : '0' } });
  try {
    const p = await app.firstWindow();
    p.setDefaultTimeout(10000);
    const errors = [];
    p.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    p.on('pageerror', error => errors.push(error.message));
    await p.addInitScript(installProbe, mode === 'unavailable');
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].show());
    await p.reload();
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await p.setViewportSize({width:1360, height:850});
    const nav = p.getByRole('navigation');
    const goto = name => nav.getByRole('button', {name, exact:true}).click();
    const stats = () => p.evaluate(() => ({...window.glassQA}));
    const snap = async name => {
      if (!output) return;
      await nav.locator('.sliding-pill').evaluate(async pill => {
        getComputedStyle(pill).transform;
        await Promise.allSettled(pill.getAnimations().map(a => a.finished));
      });
      await expect(p.locator('.liquid-canvas, .switch-lens')).toHaveCount(0);
      await p.screenshot({path:path.join(output, name + '.png')});
    };
    const gameSearch = p.getByRole('searchbox', {name:'搜索游戏'});
    await expect(gameSearch).toBeVisible();
    const addGame = p.locator('.home-tools').getByRole('button', {name:'添加游戏', exact:true});
    await expect(addGame).toBeEnabled();
    const startFace = await addGame.evaluate(readFace);
    if (mode === 'safe') assert.equal(startFace.image, 'none');
    else assert.notEqual(startFace.image, 'none', 'The resting glass face is present even without WebGL');
    assert.equal((await stats()).requests, 0, 'Startup is CSS-only');
    await p.mouse.move(1, 1);
    await addGame.hover();
    if (mode !== 'safe') await expect.poll(async () => (await stats()).requests).toBe(1);
    assert.equal((await stats()).draws, 0, 'Approaching a control does not draw a lens');
    await expect(p.locator('.liquid-canvas, .switch-lens')).toHaveCount(0);
    await gameSearch.fill('中文');
    await gameSearch.dispatchEvent('keydown', {key:'Escape', isComposing:true});
    await expect(gameSearch).toHaveValue('中文');
    await gameSearch.press('Escape');
    await expect(gameSearch).toHaveValue('');
    if (mode === 'normal') {
      const viewport = p.viewportSize();
      await p.setViewportSize({width:960,height:680});
      const favorite = p.locator('.home-segments').getByRole('radio', {name:/收藏/});
      await expect(favorite).toHaveAttribute('aria-checked','false');
      const segment = await favorite.boundingBox();
      const x = segment.x + segment.width / 2, y = segment.y + segment.height / 2;
      await p.mouse.move(x, y);
      await p.mouse.down();
      await p.mouse.move(x + 12, y, {steps:3});
      await p.keyboard.press('Escape');
      await p.mouse.up();
      await expect(favorite).toHaveAttribute('aria-checked','false');
      await favorite.click();
      await expect(favorite).toHaveAttribute('aria-checked','true');
      await p.locator('.home-segments [role="radio"]').first().click();
      await p.setViewportSize(viewport || {width:1360,height:850});
      await p.evaluate(async () => {
        const games = await window.lab.library();
        window.qa.setLibraryGames(games.map((game, i) => ({...game, favorite:i < 2})));
        window.qa.setRecents(games.map((game, i) => ({dir:game.dir, at:Date.now()-i*60000, route:'native'})));
      });
      await p.getByRole('button', {name:'扫描游戏库',exact:true}).click();
    }
    if (mode !== 'unavailable') await verifyNavigationDrag(app, p);
    await goto('设置');
    const slider = p.getByRole('slider', {name:'界面字体大小'});
    // A hover can succeed between compositor frames while the page is still
    // sliding in. Measure only the movement caused by the font preview.
    await expect(slider).toBeVisible();
    await expect(p.locator('.page-slot:not([hidden])')).toHaveCSS('transform', 'none');
    if (mode === 'normal') await checkSliderInterruption(p, slider);
    await slider.hover();
    const box = await slider.boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.mouse.down();
    await p.mouse.move(box.x + box.width - 3, box.y + box.height / 2, {steps:6});
    await expect(slider).toHaveValue('18');
    const previewBox = await slider.boundingBox();
    for (const key of ['x', 'y', 'width']) {
      assert.ok(Math.abs(previewBox[key] - box[key]) <= 1, 'Font slider moved under the pointer: ' + JSON.stringify({mode, key, box, previewBox}));
    }
    await expect(p.locator('.font-scale-control output')).toHaveText('18px');
    assert.equal(await p.evaluate(() => document.documentElement.style.getPropertyValue('--user-font-size')), '14px');
    if (mode === 'normal' && (await stats()).contexts) {
      await expect(p.locator('.liquid-range .liquid-thumb[data-glass-drawn]')).toBeVisible();
      const lens = await p.locator('.font-scale-control canvas.slider-lens').elementHandle();
      try {
        if (output) {
          // Page.screenshot can drop native pointer capture on a scaled desktop.
          const image = await captureSurface(app, {x:0, y:0, ...p.viewportSize()});
          fs.writeFileSync(path.join(output, 'slider-drag.png'), image);
        }
        // Keep the original canvas. A replacement could falsely pass the palette check.
        const pixels = () => lens.evaluate(canvas => {
          if (!canvas.isConnected) throw Error('Slider lens detached during the held drag');
          return canvas.toDataURL();
        });
        await p.waitForTimeout(1300);
        const dark = await pixels();
        await p.evaluate(() => { document.documentElement.dataset.theme='light'; });
        await expect.poll(pixels).not.toBe(dark);
      } finally {
        await lens.dispose();
        await p.evaluate(() => { document.documentElement.dataset.theme='dark'; });
      }
    }
    await p.mouse.up();
    await expect.poll(() => p.evaluate(() => document.documentElement.style.getPropertyValue('--user-font-size'))).toBe('18px');
    await slider.press('Home');
    await slider.press('ArrowRight');
    await slider.press('ArrowRight');
    await expect(slider).toHaveValue('14');
    await goto('叠加层');
    const label = p.locator('label.overlay-install-toggle');
    const toggle = label.getByRole('switch');
    const initial = await toggle.getAttribute('aria-checked');
    const compact = await toggle.evaluate(button => {
      const hit = button.getBoundingClientRect(), rail = button.querySelector('.switch-rail').getBoundingClientRect();
      // Remove transform rounding noise while retaining Chromium's 1/64 CSS-pixel layout precision.
      const layoutPx = n => Math.round(n * 64) / 64;
      return {width:layoutPx(rail.width), height:layoutPx(rail.height),
        above:layoutPx(rail.top - hit.top), below:layoutPx(hit.bottom - rail.bottom)};
    });
    assert.deepEqual(compact, {width:40, height:18, above:3, below:3});
    await toggle.click({position:{x:compact.width / 2, y:1}});
    await expect(toggle).toHaveAttribute('aria-checked', String(initial !== 'true'));
    await label.evaluate(el => el.click());
    await expect(toggle).toHaveAttribute('aria-checked', initial);
    await toggle.press('Space');
    await expect(toggle).toHaveAttribute('aria-checked', String(initial !== 'true'));
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-checked', initial);
    await checkSwitchFlicks(p, toggle);
    const rect = await toggle.boundingBox();
    const y = rect.y + rect.height / 2;
    await p.mouse.move(rect.x + (initial === 'true' ? rect.width - 6 : 6), y);
    await p.mouse.down();
    await p.mouse.move(rect.x + (initial === 'true' ? 3 : rect.width - 3), y, {steps:7});
    await p.mouse.up();
    await expect(toggle).toHaveAttribute('aria-checked', String(initial !== 'true'));

    const contrasts = {};
    if (mode === 'normal') {
      const pages = [['首页','home'], ['游戏','games'], ['组件','library'], ['叠加层','overlay'], ['附加组件','addons'], ['历史','history'], ['设置','settings']];
      for (const [theme, label] of [['dark','深色'], ['light','浅色']]) {
        await goto('设置');
        if (output) await expect(p.locator('.toast:visible')).toHaveCount(0, {timeout:10000});
        await p.getByRole('tab', {name:'界面外观', exact:true}).click();
        await p.getByRole('combobox', {name:'主题', exact:true}).click();
        await p.getByRole('option', {name:label, exact:true}).click();
        await expect(p.locator('html')).toHaveAttribute('data-theme', theme);
        if (theme === 'light') {
          await p.setViewportSize({width:780,height:650});
          for (const name of ['主题', '语言']) await checkShortSelect(p, name);
          await p.setViewportSize({width:1360,height:850});
        }
        for (const [title, id] of pages) {
          await goto(title);
          const page = p.locator('.page-slot:not([hidden])');
          await expect(page).toBeVisible();
          await expect(page.locator('.skeleton').first()).toHaveCount(0);
          await expect(p.locator('.page-slot[hidden] :is(.liquid-canvas, .switch-lens)')).toHaveCount(0);
          if (id === 'games' && theme === 'light') await checkScrollableSelect(p);
          if (id === 'home') {
            const primary = page.locator('.home-continue button.primary');
            await p.mouse.move(1, 1);
            contrasts[theme] = await buttonContrast(app, primary);
            assert.ok(contrasts[theme] >= 4.5, theme + ' primary contrast ' + contrasts[theme]);
          }
          await snap(theme + '-' + id);
        }
        const libraryNav = nav.getByRole('button', {name:'组件', exact:true});
        const hasOptics = (await stats()).contexts > 0;
        if (hasOptics) await checkSelectionFace(nav, '.sliding-pill', null, libraryNav);
        else await libraryNav.click();
        const manage = p.getByRole('button', {name:'缓存管理', exact:true});
        if (hasOptics) {
          const categories = p.getByRole('radiogroup', {name:'组件分类'});
          const next = categories.locator('button[aria-checked="false"]').first();
          await checkSelectionFace(categories, '.segment-thumb', '::before', next);
          await checkButtonRelease(p, manage);
        }
        await manage.click();
        const modal = p.getByRole('dialog', {name:'组件缓存管理'});
        const select = modal.getByRole('combobox', {name:'闲置时间'});
        await select.click();
        await expect(modal.getByRole('listbox')).toBeVisible();
        await modal.getByRole('listbox').evaluate(async list => {
          await Promise.allSettled(list.getAnimations().map(a => a.finished));
        });
        const hit = await select.evaluate(el => {
          const list = document.getElementById(el.getAttribute('aria-controls'));
          const a = el.getBoundingClientRect(), b = list.getBoundingClientRect();
          return list.parentElement === el.closest('dialog') &&
            Math.min(Math.abs(a.bottom - b.top), Math.abs(a.top - b.bottom)) <= 8 &&
            list.contains(document.elementFromPoint(b.x + b.width / 2, b.bottom - 8));
        });
        assert.ok(hit, 'The list is anchored in the dialog top layer and its far edge accepts hits');
        await snap(theme + '-dialog');
        await select.press('Home');
        await select.press('ArrowDown');
        await select.press('Enter');
        await expect(select).toHaveAttribute('data-value','30');
        await modal.getByRole('button',{name:'关闭',exact:true}).last().click();
      }
    }

    await goto('首页');
    await p.mouse.move(1,1);
    // The draft and save tests above leave timed notifications. Their exit
    // really paints the page, so start the idle measurement only after it.
    await expect(p.locator('.toast:visible')).toHaveCount(0, {timeout:13000});
    await expect(p.locator('.liquid-canvas, .switch-lens')).toHaveCount(0);
    const cdp = await p.context().newCDPSession(p);
    await cdp.send('LayerTree.enable');
    let paints = 0;
    cdp.on('LayerTree.layerPainted', () => { paints++; });
    await p.waitForTimeout(1100);
    const idleFrom = await stats();
    paints = 0;
    await p.waitForTimeout(1800);
    const idleTo = await stats();
    assert.equal(idleTo.frames - idleFrom.frames, 0, 'No animation frame requests while idle');
    assert.equal(idleTo.draws - idleFrom.draws, 0, 'No WebGL draws while idle');
    assert.equal(paints, 0, 'No page repaint while idle');
    await cdp.detach();
    if (mode === 'safe') assert.equal(idleTo.requests, 0);
    else assert.equal(idleTo.requests, 2, 'Each shared renderer requests its context once across all controls, including fallback');
    if (mode === 'normal') {
      const feature = await app.evaluate(({app}) => app.getGPUFeatureStatus().webgl2);
      if (feature === 'enabled') assert.equal(idleTo.contexts, 2);
      if (idleTo.contexts) assert.ok(idleTo.draws > 0);
      if (output && process.platform === 'win32') {
        console.log('Idle GPU engine utilization (%)', await measureWindowsGpu(app).catch(() => null));
      }
    }
    for (const action of ['hide','minimize']) {
      let heldSwitch, checkedBefore;
      if (mode === 'normal' && idleTo.contexts) {
        if (action === 'minimize') {
          await goto('设置');
          await p.getByRole('tab', {name:'窗口与启动'}).click();
          heldSwitch = p.getByRole('switch', {name:'关闭窗口时保留托盘'});
          checkedBefore = await heldSwitch.getAttribute('aria-checked');
        }
        const control = heldSwitch ?? p.getByRole('searchbox', {name:'搜索游戏'});
        const r = await control.boundingBox();
        await p.mouse.move(r.x + 12,r.y + r.height / 2);
        await p.mouse.down();
        await expect(heldSwitch ? heldSwitch.locator('.switch-lens[data-drawn]') : p.locator('.library-search[data-glass-drawn]')).toBeVisible();
      }
      await app.evaluate(({BrowserWindow}, action) => BrowserWindow.getAllWindows()[0][action](), action);
      await expect(p.locator('html')).toHaveAttribute('data-window-hidden','');
      await expect(p.locator('.liquid-canvas, .switch-lens')).toHaveCount(0);
      const hiddenFrom = await stats();
      await p.waitForTimeout(500);
      const hiddenTo = await stats();
      assert.equal(hiddenTo.frames, hiddenFrom.frames);
      assert.equal(hiddenTo.draws, hiddenFrom.draws);
      await app.evaluate(({BrowserWindow}) => { const w=BrowserWindow.getAllWindows()[0]; if(w.isMinimized()) w.restore(); w.show(); });
      if (mode === 'normal' && idleTo.contexts) await p.mouse.up();
      if (heldSwitch) await expect(heldSwitch).toHaveAttribute('aria-checked', checkedBefore);
      await expect(nav).toHaveAttribute('data-pill-ready','true');
    }
    await goto('设置');
    await p.getByRole('tab',{name:'界面外观',exact:true}).click();
    const compatible = p.getByRole('switch',{name:'界面兼容模式'});
    if (mode === 'safe') {
      await compatible.click();
      await expect(compatible).toHaveAttribute('aria-checked','false');
      await expect(p.locator('html')).toHaveAttribute('data-safe-graphics','true');
      await slider.press('ArrowRight');
      assert.equal((await stats()).requests, 0, 'A software-rendered process stays in CSS until restart');
    } else {
      await compatible.click();
      await expect(p.locator('html')).toHaveAttribute('data-safe-graphics','true');
      await expect(p.locator('.liquid-canvas, .switch-lens')).toHaveCount(0);
      await compatible.click();
      await expect(p.locator('html')).toHaveAttribute('data-safe-graphics','false');
    }
    await p.emulateMedia({reducedMotion:'reduce'});
    await slider.press('ArrowRight');
    await expect(p.locator('.liquid-canvas, .switch-lens')).toHaveCount(0);
    assert.deepEqual(errors, []);
    console.log('Desktop glass', mode, { ...idleTo, contrasts, idleFrames:0, idleDraws:0, idlePaints:0, hiddenFrames:0 });
  } finally { await close(); }
}

(async () => {
  const { glass: output } = qaOutput();
  if (output) fs.mkdirSync(output, {recursive:true});
  for (const mode of ['normal','safe','unavailable']) await run(mode, output);
})().catch(error => { console.error(error); process.exitCode = 1; });
