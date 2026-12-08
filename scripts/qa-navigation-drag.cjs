const assert = require('node:assert/strict');
const { expect } = require('@playwright/test');

async function center(locator) {
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function drag(page, track, from, to, cancel) {
  await track.locator('.sliding-pill').evaluate(async el => {
    getComputedStyle(el).transform;
    await Promise.allSettled(el.getAnimations().map(animation => animation.finished));
  });
  const start = await center(from), end = await center(to);
  const half = {x:(start.x + end.x) / 2, y:(start.y + end.y) / 2};
  const role = await from.evaluate(el => el.getAttribute('role') || el.type);
  const assertSelected = locator => role === 'radio' ? expect(locator).toBeChecked() :
    role === 'tab' ? expect(locator).toHaveAttribute('aria-selected', 'true') : expect(locator).toHaveAttribute('aria-current', 'page');
  const count = await to.evaluateHandle(el => {
    let clicks = 0;
    const record = () => clicks++;
    el.addEventListener('click', record);
    return { finish() { el.removeEventListener('click', record); return clicks; } };
  });
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(half.x, half.y, {steps:5});
  await expect(track).toHaveAttribute('data-dragging', '');
  await assertSelected(from);
  const pill = await center(track.locator('.sliding-pill'));
  assert.ok(Math.hypot(pill.x - half.x, pill.y - half.y) < 5, 'The pill follows the pointer between destinations');
  await page.mouse.move(end.x, end.y, {steps:4});
  if (cancel === 'escape') await page.keyboard.press('Escape');
  if (cancel === 'outside') {
    const box = await track.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height + 12);
  }
  await page.mouse.up();
  await expect(track).not.toHaveAttribute('data-dragging', '');
  await assertSelected(cancel ? from : to);
  assert.equal(await count.evaluate(c => c.finish()), cancel ? 0 : 1);
  await count.dispose();
  if (!cancel) await expect(to).toBeFocused();
}

async function settingsSwitch(app, page) {
  const toggle = page.getByRole('switch', {name:'关闭窗口时保留托盘'});
  await expect(toggle).toHaveAttribute('aria-checked','false');
  const knob = toggle.locator('.liquid-thumb');
  // The newly activated settings panel can still be moving. Compare both boxes in the same frame.
  const size = await toggle.evaluate(button => {
    const hit = button.getBoundingClientRect(), rail = button.querySelector('.switch-rail').getBoundingClientRect();
    return {width:rail.width, height:rail.height, above:rail.top - hit.top, below:hit.bottom - rail.bottom};
  });
  assert.deepEqual(size, {width:48, height:22, above:3, below:3});
  const start = await center(knob);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  const lens = toggle.locator('.switch-lens[data-drawn]');
  if (await page.evaluate(() => window.glassQA.contexts === 2)) {
    // Sample the actual offscreen shader output. The held lens must extend
    // above and below the rail, reveal the track, and remain steady while held.
    const painted = () => lens.evaluate(canvas => {
      const box = canvas.getBoundingClientRect(), knob = canvas.parentElement.querySelector('.liquid-thumb').getBoundingClientRect();
      const column = Math.round((knob.x + knob.width / 2 - box.x) * canvas.width / box.width);
      const data = canvas.getContext('2d').getImageData(column, 0, 1, canvas.height).data;
      let opaque = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] >= 235) opaque++;
      const mid = Math.round((knob.y + knob.height / 2 - box.y) * canvas.height / box.height) * 4;
      return { scale: opaque * box.height / canvas.height / knob.height, center: Math.max(...data.slice(mid, mid + 3)) };
    });
    await expect.poll(async () => (await painted()).center).toBeLessThan(225);
    await expect.poll(() => page.evaluate(async () => {
      const before = window.glassQA.draws;
      await new Promise(resolve => setTimeout(resolve, 120));
      return window.glassQA.draws - before;
    }), {message:'A stationary press settles'}).toBe(0);
    const {scale} = await painted();
    assert.ok(scale > 1.19 && scale < 1.40, `Pressed desktop knob scale: ${scale}`);
  }
  await page.mouse.move(start.x + 16, start.y, {steps:4});
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(toggle).toHaveAttribute('aria-checked','false');
  await expect(lens).toHaveCount(0);
  const point = await toggle.evaluate(el => {
    const box = el.getBoundingClientRect();
    return {x:Math.floor(box.right - 7), y:Math.floor(box.top + box.height / 2), width:1, height:1};
  });
  const trackPixel = () => app.evaluate(async ({BrowserWindow}, point) => {
    const pixel = await BrowserWindow.getAllWindows()[0].webContents.capturePage(point);
    return Array.from(pixel.toBitmap().subarray(0, 3));
  }, point);
  const off = await trackPixel();
  await page.evaluate(() => window.qa.holdSettingsSave());
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 8, start.y, {steps:4});
  await expect.poll(async () => Math.abs((await center(knob)).x - start.x - 8),
    {message:'The dragged spring catches the pointer at its original grab offset'}).toBeLessThan(1.5);
  const fraction = await toggle.evaluate(el => Number(el.style.getPropertyValue('--drag-fraction')));
  assert.ok(fraction > .2 && fraction < .7);
  await expect.poll(trackPixel, {message:'The painted track color follows the thumb during a drag'}).not.toEqual(off);
  await page.mouse.move(start.x + 24, start.y);
  await page.mouse.up();
  await expect(toggle).toHaveAttribute('aria-checked','true');
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-checked','false');
  assert.deepEqual(await page.evaluate(() => window.qa.audit().trayWrites), [true]);
  await page.evaluate(() => window.qa.finishSettingsSave());
  await expect.poll(() => page.evaluate(() => window.qa.audit().trayWrites)).toEqual([true, false]);
  await expect(toggle).toBeFocused();
  await page.evaluate(() => window.qa.holdSettingsSave());
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-checked','true');
  await expect.poll(() => page.evaluate(() => window.qa.audit().trayWrites)).toEqual([true, false, true]);
  await page.evaluate(() => window.qa.finishSettingsSave('Fixture preference save failed'));
  await expect(toggle).toHaveAttribute('aria-checked','false');
}

module.exports = async function verifyNavigationDrag(app, page) {
  const nav = page.getByRole('navigation');
  const item = name => nav.getByRole('button', {name, exact:true});
  await drag(page, nav, item('首页'), item('游戏'), 'escape');
  await drag(page, nav, item('首页'), item('游戏'));
  const strip = page.locator('.tabs-capsule:visible');
  const tabs = strip.getByRole('tab');
  await drag(page, strip, tabs.first(), tabs.last(), 'outside');
  await drag(page, strip, tabs.first(), tabs.last());
  await tabs.last().press('Home');
  await expect(tabs.first()).toBeFocused();

  await page.setViewportSize({width:580, height:700});
  await expect.poll(() => strip.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(30);
  const start = await center(tabs.first()), box = await strip.boundingBox();
  await page.mouse.move(start.x,start.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 5,start.y,{steps:6});
  await expect.poll(() => strip.evaluate(el => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeLessThan(2);
  await page.mouse.up();
  await expect(tabs.last()).toHaveAttribute('aria-selected','true');
  await tabs.last().press('Home');
  await page.setViewportSize({width:1360, height:850});

  await item('叠加层').click();
  const modes = page.getByRole('group', {name:'监控显示模式'});
  const track = modes.locator('[data-pill-axis]');
  const radio = name => modes.getByRole('radio', {name, exact:true});
  await expect(track).toHaveAttribute('data-pill-ready', 'true');
  const original = await modes.locator('input:checked + span').innerText();
  await radio('隐藏').check();
  await drag(page, track, radio('隐藏'), radio('详细'), 'escape');
  await drag(page, track, radio('隐藏'), radio('详细'));
  await drag(page, track, radio('详细'), radio('精简'));
  await radio('精简').press('ArrowRight');
  await expect(radio('详细')).toBeChecked();
  await radio(original).check();
  await drag(page, nav, item('叠加层'), item('设置'));
  const categories = page.getByRole('tablist', {name:'设置分类'});
  const tab = name => categories.getByRole('tab', {name, exact:true});
  await drag(page, categories, tab('界面外观'), tab('窗口与启动'));
  await settingsSwitch(app, page);
  await page.setViewportSize({width:780,height:680});
  assert.ok((await center(tab('软件更新'))).y > (await center(tab('窗口与启动'))).y + 12);
  await drag(page, categories, tab('窗口与启动'), tab('软件更新'));
  await tab('软件更新').press('Home');
  await page.setViewportSize({width:1360,height:850});
  await expect(tab('界面外观')).toBeFocused();
};
