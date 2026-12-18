const assert = require('node:assert/strict');
const { expect } = require('@playwright/test');

// Observe the first React commit after Escape. A Playwright round trip can
// easily outlast the fade, especially when the full regression suite is busy.
async function checkDismissal(page, trigger, selector, { animated = true, reopen = false } = {}) {
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const snapshot = await trigger.evaluate(async (button, { selector, reopen }) => {
    const panel = document.querySelector(selector);
    await Promise.allSettled(panel.getAnimations().map(animation => animation.finished));
    const box = panel.getBoundingClientRect();
    const closed = new Promise(resolve => {
      const observer = new MutationObserver(() => {
        if (button.getAttribute('aria-expanded') !== 'false') return;
        observer.disconnect();
        resolve();
      });
      observer.observe(button, { attributes: true, attributeFilter: ['aria-expanded'] });
    });
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await closed;
    const fade = panel.getAnimations().find(animation => animation.transitionProperty === 'opacity');
    const sample = {
      focused: document.activeElement === button,
      connected: panel.isConnected,
      inert: panel.inert,
      hidden: panel.getAttribute('aria-hidden'),
      intercepts: panel.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
      duration: fade?.effect.getTiming().duration || 0,
    };
    if (reopen) button.click();
    return sample;
  }, { selector, reopen });
  assert.equal(snapshot.focused, true, `${selector} returns focus on Escape`);
  assert.equal(snapshot.intercepts, false, `${selector} releases pointer hit testing immediately`);
  assert.equal(snapshot.connected, animated, `${selector} is retained only for an actual transition`);
  if (animated) {
    assert.equal(snapshot.inert, true);
    assert.equal(snapshot.hidden, 'true');
    assert.equal(snapshot.duration, 90);
  }
  if (reopen) {
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await page.locator(selector).evaluate(async panel => {
      await Promise.allSettled(panel.getAnimations().map(animation => animation.finished));
    });
    await expect(page.locator(selector)).toHaveCount(1);
    assert.equal(await page.locator(selector).evaluate(panel => panel.inert), false);
    await page.keyboard.press('Escape');
  }
  await expect(page.locator(selector)).toHaveCount(0);
}

module.exports = async function checkMenuMotion(page) {
  const select = page.getByRole('combobox', { name: '渲染资源开销', exact: true });
  const more = page.locator('.game-detail .apply-bar').getByRole('button', { name: '更多操作' });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await checkDismissal(page, select, '.select-popup', { reopen: true });
  await checkDismissal(page, more, '.action-menu-items');
  await more.click();
  await page.keyboard.press('Tab');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  assert.equal(await page.evaluate(() => !!document.activeElement.closest('.action-menu-items')), false);

  await page.getByRole('button', { name: '批量扫描', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '批量兼容性扫描' });
  await checkDismissal(page, dialog.getByRole('button', { name: '导出完整报告' }), '.batch-export-menu');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '关闭报告', exact: true }).click();

  // A portal whose anchor has moved must leave immediately, even with motion on.
  for (const event of ['resize', 'blur']) {
    await select.click();
    const removed = await select.evaluate((button, type) => {
      const popup = document.querySelector('.select-popup');
      window.dispatchEvent(new Event(type));
      return !!popup && !popup.isConnected && button.getAttribute('aria-expanded') === 'false';
    }, event);
    assert.equal(removed, true, event + ' must remove the portal before returning to Chromium');
  }
  await select.click();
  const moved = await select.evaluate(button => {
    for (let parent = button.parentElement; parent; parent = parent.parentElement) {
      if (!/auto|scroll/.test(getComputedStyle(parent).overflowY) || parent.scrollHeight - parent.clientHeight < 8) continue;
      const before = button.getBoundingClientRect().top;
      parent.scrollTop += parent.scrollTop > 8 ? -8 : 8;
      if (Math.abs(button.getBoundingClientRect().top - before) > 1) return true;
    }
    return false;
  });
  assert.equal(moved, true, 'the selector scrolled with its containing panel');
  await expect(page.locator('.select-popup')).toHaveCount(0);
  await select.click();
  const nav = page.getByRole('navigation');
  // Programmatic navigation has no outside pointer event to close a body portal.
  await nav.getByRole('button', { name: '首页', exact: true }).evaluate(button => button.click());
  await expect(page.locator('.select-popup')).toHaveCount(0);
  await nav.getByRole('button', { name: '游戏', exact: true }).click();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await checkDismissal(page, select, '.select-popup', { animated: false });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const safe = await page.evaluate(() => {
    const root = document.documentElement;
    const previous = root.getAttribute('data-safe-graphics');
    root.dataset.safeGraphics = 'true';
    return previous;
  });
  try {
    await checkDismissal(page, more, '.action-menu-items', { animated: false });
  } finally {
    await page.evaluate(previous => {
      const root = document.documentElement;
      if (previous === null) delete root.dataset.safeGraphics;
      else root.dataset.safeGraphics = previous;
    }, safe);
    await page.emulateMedia({ reducedMotion: null });
  }
};
