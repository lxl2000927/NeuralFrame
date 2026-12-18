const assert = require('node:assert/strict');
const path = require('node:path');
const { expect } = require('@playwright/test');

async function checkGameTabSwitch(page) {
  const list = page.locator('.game-list');
  const {before, firstFrame} = await list.getByRole('button', {name:/Unconfigured game/}).evaluate(async row => {
    function readTabs() {
      const track = document.querySelector('.game-detail .tabs-capsule[data-pill-ready="true"]');
      const active = track.querySelector('[aria-selected="true"]');
      return {
        top: track.getBoundingClientRect().top,
        summaryHeight: document.querySelector('.game-overview .installed-strip').getBoundingClientRect().height,
        fill: getComputedStyle(active).backgroundColor,
        icons: [...track.querySelectorAll('button > svg')].map(icon => icon.getBoundingClientRect().x),
      };
    }
    // Switching away from a pending edit removes its dot. Inspect the very first paint.
    const before = readTabs();
    row.click();
    await new Promise(requestAnimationFrame);
    const firstFrame = readTabs();
    return {before, firstFrame};
  });
  await expect(page.locator('.game-detail h1')).toHaveText('Unconfigured game');
  assert.deepEqual(firstFrame, before, 'Switching games must not flash the selected fill or shift tab labels');
  await expect(page.locator('.game-tab-content')).toHaveAttribute('aria-busy','false');
  const finalY = await page.locator('.game-detail .tabs-capsule').evaluate(el=>el.getBoundingClientRect().top);
  assert.equal(finalY, firstFrame.top, 'Verification arriving after a cold read must not shift tabs');
  await list.getByRole('button', {name:/Workflow test/}).click();
  await expect(page.locator('.game-detail h1')).toHaveText('Workflow test');
}

async function checkPill(target, axis) {
  const sample = await target.evaluate(async (button, axis) => {
    const track = button.closest('.sliding-segments, [data-pill-ready]');
    const pill = track.querySelector(':scope > :is(.sliding-pill, .segment-thumb)');
    const coordinate = () => new DOMMatrixReadOnly(getComputedStyle(pill).transform)[axis];
    const frame = () => new Promise(requestAnimationFrame);
    await Promise.allSettled(pill.getAnimations().map(a => a.finished));
    const from = coordinate();
    button.click();
    await frame();
    await frame();
    const move = pill.getAnimations().find(a => a.transitionProperty === 'transform');
    if (!move) return null;
    move.pause();
    move.currentTime = move.effect.getTiming().duration / 5;
    const during = coordinate();
    move.play();
    await move.finished;
    return { from, during, to: coordinate() };
  }, axis);
  assert.ok(sample, 'The active indicator has a running transform transition after layout observation');
  const progress = (sample.during - sample.from) / (sample.to - sample.from);
  assert.ok(progress > 0 && progress < 1, JSON.stringify(sample));
}

async function checkDisclosure(details) {
  const samples = await details.evaluate(async el => {
    const samples = [];
    for (const open of [true, false]) {
      const before = el.offsetHeight;
      el.querySelector('summary').click();
      await new Promise(requestAnimationFrame);
      const motion = el.getAnimations({subtree:true}).find(a =>
        a.effect.getKeyframes().some(k => 'height' in k || 'blockSize' in k));
      // Chromium may omit the native ::details-content pseudo-element from
      // getAnimations(). In that case verify actual layout on painted frames.
      if (!motion && CSS.supports('selector(details::details-content)')) {
        const times = getComputedStyle(el, '::details-content').transitionDuration.split(',');
        const duration = Math.max(...times.map(value => parseFloat(value) * (value.endsWith('ms') ? 1 : 1000)));
        if (!duration || duration > 1000) throw Error('Invalid disclosure duration: ' + duration);
        const heights = [];
        const until = performance.now() + duration;
        do {
          heights.push(el.offsetHeight);
          await new Promise(requestAnimationFrame);
        } while (performance.now() < until);
        const after = el.offsetHeight;
        const during = heights.find(height => height > Math.min(before,after) && height < Math.max(before,after));
        samples.push({before, during, after, open:el.open === open});
        continue;
      }
      if (!motion) throw Error('Disclosure has no size animation');
      motion.pause();
      motion.currentTime = motion.effect.getTiming().duration / 5;
      const during = el.offsetHeight;
      motion.play();
      await motion.finished;
      samples.push({ before, during, after:el.offsetHeight, open:el.open === open });
    }
    return samples;
  });
  for (const {before, during, after, open} of samples) {
    assert.ok(open && during > Math.min(before,after) && during < Math.max(before,after), JSON.stringify(samples));
  }
}

async function checkGlow(target, expected) {
  await target.hover();
  const writes = await target.evaluate(async el => {
    const box = el.getBoundingClientRect();
    let writes = 0;
    const observer = new MutationObserver(records => { writes += records.length; });
    observer.observe(el, { attributes:true, attributeFilter:['style'] });
    for (let i = 0; i < 4; i++) {
      el.dispatchEvent(new PointerEvent('pointermove', {bubbles:true, pointerType:'mouse', clientX:box.left+5+i, clientY:box.top+5+i}));
      await new Promise(requestAnimationFrame);
    }
    observer.disconnect();
    return writes;
  });
  if (expected) assert.ok(writes > 0 && writes <= 8, 'Only the two glow coordinates change per frame');
  else assert.equal(writes, 0, 'A surface without a pointer glow receives no inline writes');
}

async function buttonContrast(app, button, hover = false, pressed = false) {
  const sample = await button.evaluate(async el => {
    await new Promise(requestAnimationFrame);
    // Page entry moves the sampling coordinate and blends the button with the window.
    const slot = el.closest('.page-slot');
    await Promise.allSettled((slot?.getAnimations() || []).map(a => a.finished));
    await Promise.allSettled(el.getAnimations().map(a => a.finished));
    const box=el.getBoundingClientRect();
    return {x:Math.floor(box.left+8), y:Math.floor(box.top+box.height/2), hover:el.matches(':hover'), pressed:el.matches(':active')};
  });
  assert.deepEqual([sample.hover,sample.pressed],[hover,pressed]);
  // Locator screenshots scroll their target and can clear :hover/:active in Electron.
  // Capture the painted fill directly without moving the pointer.
  return app.evaluate(async ({ BrowserWindow }, {x,y}) => {
    const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage({x,y,width:1,height:1});
    const [b,g,r] = image.toBitmap();
    const linear = x => x/255 <= 0.04045 ? x/255/12.92 : ((x/255+0.055)/1.055) ** 2.4;
    return 1.05 / (0.05 + 0.2126*linear(r) + 0.7152*linear(g) + 0.0722*linear(b));
  }, sample);
}

module.exports = async function verifySurfaceMotion(app, page, output) {
  const nav = page.getByRole('navigation');
  const graphics = page.getByRole('tab', {name:'Graphics & frame generation'});
  await page.emulateMedia({reducedMotion:'no-preference'});
  await checkGameTabSwitch(page);
  await checkPill(page.locator('.tabs [role="tab"]').nth(1), 'm41');
  await graphics.click();
  await checkPill(nav.getByRole('button',{name:'Settings',exact:true}), 'm42');
  await page.getByRole('tab',{name:'Appearance',exact:true}).click();
  await page.getByRole('combobox',{name:'Theme',exact:true}).click();
  await page.getByRole('option',{name:'Light',exact:true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  await nav.getByRole('button',{name:'Games',exact:true}).click();
  const details = page.locator('details.setup-unavailable-routes');
  await checkDisclosure(details);
  await checkGlow(graphics, false);
  await checkGlow(nav.getByRole('button',{name:'Games',exact:true}), false);
  await checkGlow(page.getByRole('combobox',{name:'Rendering API',exact:true}), false);
  await checkGlow(page.locator('.game-overview'), true);
  const apply = page.locator('.apply-bar button.primary:enabled');
  await checkGlow(apply, true);
  await expect(apply).toHaveCSS('color','rgb(255, 255, 255)');
  const contrasts = {};
  for (const safe of [false,true]) {
    await page.evaluate(safe=>{document.documentElement.dataset.safeGraphics=String(safe);},safe);
    if (safe) {
      await checkGlow(apply,false);
      const thumb=page.locator('button[role="switch"] .liquid-thumb').first();
      assert.equal(await thumb.evaluate(el=>getComputedStyle(el).transitionDuration),'0s');
      await details.locator('summary').press('Enter');
      assert.ok(await details.evaluate(el=>el.open && el.getAnimations({subtree:true}).length===0));
      await details.locator('summary').press('Enter');
    }
    const mode = safe ? 'solid' : 'glass';
    await page.mouse.move(1,1);
    contrasts[mode] = await buttonContrast(app,apply);
    const height = await apply.evaluate(el=>el.offsetHeight);
    await apply.hover({position:{x:8,y:Math.floor(height/2)}});
    contrasts[mode+'Hover'] = await buttonContrast(app,apply,true);
    await page.mouse.down();
    contrasts[mode+'Pressed'] = await buttonContrast(app,apply,true,true);
    await page.mouse.move(1,1);
    await page.mouse.up();
  }
  await page.evaluate(()=>{document.documentElement.dataset.safeGraphics="false";});
  await page.emulateMedia({reducedMotion:'reduce'});
  await checkGlow(apply,false);
  await details.locator('summary').press('Space');
  assert.ok(await details.evaluate(el=>el.open && el.getAnimations({subtree:true}).every(a=>a.effect.getTiming().duration<=1)));
  await details.locator('summary').press('Space');
  await page.emulateMedia({reducedMotion:null});
  for (const [state,ratio] of Object.entries(contrasts)) assert.ok(ratio >= 4.5, state+' contrast '+ratio);
  console.log('Light primary contrast',Object.fromEntries(Object.entries(contrasts).map(([key,value])=>[key,Number(value.toFixed(2))])));
  if (output) await page.screenshot({path:path.join(output,'game-light-primary-1440.png'),animations:'disabled'});
  await page.setViewportSize({width:960,height:640});
  await nav.getByRole('button',{name:'Home',exact:true}).click();
  await page.emulateMedia({reducedMotion:'no-preference'});
  await checkPill(page.getByRole('radio',{name:/Favorites/}), 'm41');
  await page.setViewportSize({width:420,height:640});
  const home = page.getByRole('radiogroup',{name:'Home'});
  assert.ok(await home.getByRole('radio').evaluateAll(buttons => buttons.every(button => {
    const label = document.createRange();
    label.selectNodeContents(button);
    const text = label.getBoundingClientRect(), box = button.getBoundingClientRect();
    return text.left >= box.left && text.right <= box.right && text.height <= box.height;
  })), 'Compact home labels fit their segments at the largest English text size');
};
module.exports.buttonContrast = buttonContrast;

// Use device pixels without changing the active input surface. Playwright's
// clipped screenshot may resize it during a drag on a scaled desktop.
module.exports.captureSurface = async function captureSurface(app, bounds) {
  const { x, y, width, height } = bounds;
  const left = Math.floor(x), top = Math.floor(y);
  const png = await app.evaluate(async ({ BrowserWindow }, rect) => {
    const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage(rect);
    if (image.isEmpty()) throw Error('Empty compositor capture');
    return image.toPNG().toString('base64');
  }, { x:left, y:top, width:Math.ceil(x + width) - left, height:Math.ceil(y + height) - top });
  return Buffer.from(png, 'base64');
};
