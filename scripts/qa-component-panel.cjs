const { launchFixture } = require('../test/fixtures/launch-electron.cjs');
const { expect } = require('@playwright/test');
const path = require("node:path"),
  fs = require("node:fs"),
  assert = require("node:assert/strict");
const { DEFINITIONS } = require("../src/core/component-definitions");
const output = process.env.NEURALFRAME_QA_OUT;
if (output) fs.mkdirSync(output, { recursive: true });
const available = {
  kind: "selectable",
  ready: true,
  assessment: "supported",
  reason: "QA installation adapter",
};
const pack = (id, component, version) => ({
  id,
  component,
  name: DEFINITIONS[component].name,
  version,
  size: 2048,
  downloaded: false,
  compatibility: available,
});
const components = [
  "mfg-renodx",
  "dlss-sr",
  "dlss-fg",
  "renodx-nr",
  "renodx-multipass",
  "feeder",
  "reshade",
  "streamline",
];
const snapshot = {
  root: "QA component panel",
  definitions: DEFINITIONS,
  warnings: [],
  runtimePacks: components.map((id) =>
    pack(id, id, id === "mfg-renodx" ? "1.5.5" : "QA 1"),
  ),
  packages: components.map((id) => ({
    id: id + "-old",
    component: id,
    version: id === "mfg-renodx" ? "1.12.0" : "QA previous",
    source: id === "mfg-renodx" ? "mavismmg/MFGAdaUnlock-RenoDx" : "QA",
    present: true,
    compatibility: available,
  })),
  updates: {
    checkedAt: new Date().toISOString(),
    errors: [],
    candidates: [
      {
        id: "mfg-test",
        component: "mfg-renodx",
        tag: "1.9.0",
        name: "renodx-mfgunlock.addon64",
        repo: "mavismmg/MFGAdaUnlock-RenoDx",
        downloadable: true,
        stale: true,
        sha256: "a".repeat(64),
        size: 2048,
        compatibility: {
          kind: "pending",
          ready: false,
          assessment: "unsupported",
        },
      },
      ...Array.from({ length: 115 }, (_, i) => ({
        id: "reshade-history-" + i,
        component: "reshade",
        provider: "reshade",
        repo: "crosire/reshade",
        tag: "QA-history-1.0." + i,
        releaseOnly: true,
        downloadable: false,
      })),
    ],
  },
};
(async () => {
  const { app, close } = await launchFixture();
  try {
    const p = await app.firstWindow();
    p.setDefaultTimeout(15000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].show(),
    );
    await p.setViewportSize({ width: 1600, height: 1000 });
    await p.evaluate(
      (value) => window.qa.setComponentStatusFixture(value),
      snapshot,
    );
    await p
      .getByRole("navigation")
      .getByRole("button", { name: "组件", exact: true })
      .click();
    const catalog = p.locator(".component-catalog"),
      page = p.locator(".library-page"),
      drawer = p.locator(".component-drawer");
    const categories = catalog.getByRole("radiogroup", {name:"组件分类"});
    const compactCategories = catalog.getByRole("combobox", {name:"组件分类", exact:true});
    await expect(catalog.locator(".component-list")).toHaveCSS("backdrop-filter", "none");
    await p.setViewportSize({width:960, height:640});
    const all = categories.getByRole("radio", {name:/^全部/});
    const frameGen = categories.getByRole("radio", {name:/^帧生成/});
    await expect(all).toBeChecked();
    const stripWidth = await categories.evaluate(el => el.clientWidth);
    const start = await all.boundingBox(), finish = await frameGen.boundingBox();
    const thumb = categories.locator(".segment-thumb");
    await p.mouse.move(finish.x + finish.width / 2, finish.y + finish.height / 2);
    await p.mouse.down();
    await expect(all).toBeChecked();
    assert.ok(Math.abs((await thumb.boundingBox()).x - start.x) < 1, "Pressing another segment keeps the thumb at its starting point");
    await p.mouse.up();
    await expect(frameGen).toBeChecked();
    await expect.poll(async () => Math.abs((await thumb.boundingBox()).x - finish.x)).toBeLessThan(1);
    await frameGen.press("Home");
    await expect(all).toBeFocused();
    await expect.poll(async () => Math.abs((await thumb.boundingBox()).x - start.x)).toBeLessThan(1);
    await p.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await p.mouse.down();
    await p.mouse.move(finish.x + finish.width / 2, finish.y + finish.height / 2, {steps:8});
    await expect(all).toBeChecked();
    await p.mouse.up();
    await expect(frameGen).toBeChecked();
    assert.equal(await categories.evaluate(el => el.clientWidth), stripWidth, "Counts leave the slider track stable");
    await p.setViewportSize({width:740, height:640});
    await expect(compactCategories).toHaveAttribute("data-value", "fg");
    await compactCategories.click();
    await p.getByRole("option", {name:/运行库与加载/}).click();
    await expect(catalog.locator('[data-component="reshade"]').first()).toBeVisible();
    await p.setViewportSize({width:960, height:640});
    await expect(categories.getByRole("radio", {name:/^运行库与加载/})).toBeChecked();
    for (const radio of await categories.getByRole("radio").all()) {
      assert.ok(await radio.evaluate(el => el.querySelector(".component-category-label").offsetWidth <= el.clientWidth),
        "Each full category label and count fits inside its segment");
    }
    await categories.getByRole("radio", {name:/^全部/}).click();
    await p.setViewportSize({width:1600, height:1000});
    const first = catalog.locator('[data-component="mfg-renodx"]'),
      toggle = first.locator(".component-history-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toContainText("其他版本");
    await expect(catalog.getByText("自动匹配")).toHaveCount(0);
    const labels = first.locator(".component-version-label strong");
    const sorted = ["1.12.0", "1.9.0", "1.5.5"];
    await expect(labels).toHaveText(["1.12.0"]);
    await toggle.click();
    await expect(labels).toHaveText(sorted);
    await first.locator(".component-name").first().click();
    const detailVersion = drawer.locator(".component-essentials strong");
    await expect(detailVersion).toHaveText("1.12.0");
    await p.keyboard.press("Alt+ArrowDown");
    await expect(detailVersion).toHaveText("1.9.0");
    await p.keyboard.press("Alt+ArrowDown");
    await expect(detailVersion).toHaveText("1.5.5");
    await p.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await toggle.click();
    await expect(labels).toHaveText(["1.12.0"]);
    const search = catalog.getByRole("searchbox", { name: "搜索组件" });
    await search.fill("mfg-renodx");
    await expect(labels).toHaveText(sorted);
    await search.fill("");
    await expect(labels).toHaveText(["1.12.0"]);
    const filters = catalog.getByRole("button", {name:"筛选", exact:true});
    await filters.click();
    const source = catalog.getByRole("combobox", {name:"来源筛选"});
    await source.click();
    await p.getByRole("option", {name:"mavismmg/MFGAdaUnlock-RenoDx", exact:true}).click();
    await expect(labels).toHaveText(sorted.slice(0,2));
    await source.click();
    await p.locator('.select-popup [role="option"][data-value="all"]').click();
    await filters.click();
    await expect(labels).toHaveText(["1.12.0"]);
    const aligned = await catalog
      .locator(".component-history-toggle")
      .evaluateAll((items) =>
        items.map((el) => ({
          x: el.getBoundingClientRect().x,
          w: el.getBoundingClientRect().width,
        })),
      );
    assert.ok(aligned.length > 2);
    assert.ok(
      aligned.every(
        (r) =>
          Math.abs(r.x - aligned[0].x) < 2 && Math.abs(r.w - aligned[0].w) < 2,
      ),
      "History controls share an aligned column",
    );
    const reshade = catalog.locator('[data-component="reshade"]');
    const history = reshade.locator("[data-version-id]");
    const reshadeToggle = reshade.locator(".component-history-toggle");
    await reshadeToggle.click();
    const initialCount = await history.count();
    assert.ok(initialCount > 1 && initialCount < 30, "Expanding a long history only mounts the initial batch");
    const more = reshade.locator(".component-history-more button");
    await more.evaluate(button => button.focus({preventScroll:true}));
    await p.keyboard.press("Enter");
    await expect(history.nth(initialCount).locator(".component-history-name")).toBeFocused();
    // Searching must see versions that have never been rendered.
    await reshadeToggle.click();
    await search.fill("abcde");
    await search.scrollIntoViewIfNeeded();
    const field = catalog.locator(".library-search");
    const box = await field.boundingBox();
    for (const [x, caret] of [[box.x + 4, 0], [box.x + box.width - 3, 5]]) {
      await search.evaluate(el => { el.setSelectionRange(2, 2); el.blur(); });
      await p.mouse.click(x, box.y + box.height / 2);
      await expect(search).toBeFocused();
      assert.equal(await search.evaluate(el => el.selectionStart), caret, "Clicking the glass edge places the caret");
      await expect(field).toHaveCSS("outline-style", "none");
    }
    await field.getByRole("button", {name:"清除搜索"}).click();
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("");
    await search.press("Tab");
    await p.keyboard.press("Shift+Tab");
    await expect(search).toBeFocused();
    await expect(field).toHaveCSS("outline-style", "solid");
    await expect(field).toHaveCSS("outline-offset", "-3px");
    await search.fill("QA-history");
    const firstHistory = reshade.locator("tr[data-history]").first();
    await expect(firstHistory).toBeVisible();
    const original = await firstHistory.elementHandle();
    await search.press("End");
    await search.press("-");
    await expect(catalog.locator(".component-list")).toHaveAttribute("aria-busy", "false");
    assert.ok(await original.evaluate(el => el.isConnected), "Refining the same matches keeps the existing history row");
    await original.dispose();
    await search.fill("QA-history-1.0.57");
    await expect(history).toHaveCount(1);
    await expect(history).toContainText("QA-history-1.0.57");
    await search.fill("");
    await expect(reshadeToggle).toHaveAttribute("aria-expanded", "false");
    await reshadeToggle.click();
    while (await more.count()) {
      const previous = await history.count();
      await history.last().scrollIntoViewIfNeeded();
      await expect.poll(() => history.count()).toBeGreaterThan(previous);
    }
    await expect(history).toHaveCount(117);
    await expect(reshade.locator(".component-version-label strong")).toHaveText([
      "QA 1", ...Array.from({length:115}, (_,i) => "QA-history-1.0." + (114 - i)), "QA previous",
    ]);
    await p.emulateMedia({reducedMotion:"no-preference"});
    const closing = await reshade.evaluate(async group => {
      const trigger = group.querySelector(".component-history-toggle");
      const first = group.querySelector("[data-history]");
      await Promise.allSettled(first.getAnimations().map(a => a.finished));
      trigger.click();
      await Promise.resolve();
      const check = {
        expanded: trigger.ariaExpanded,
        inactive: [...group.rows].slice(1).filter(row => row.inert).length,
        fading: [...group.rows].filter(row => row.getAnimations().some(a => a.transitionProperty === "opacity")).length,
      };
      // Re-open before the exit completes. A late transition callback must
      // not discard already paged data or close the group a second time.
      trigger.click();
      await Promise.resolve();
      await Promise.allSettled(first.getAnimations().map(a => a.finished));
      return check;
    });
    assert.deepEqual(closing, {expanded:"false", inactive:116, fading:6});
    await expect(history).toHaveCount(117);
    await expect(reshade.locator("tr[inert]")).toHaveCount(0);
    await reshadeToggle.click();
    await expect(history).toHaveCount(1);
    await p.emulateMedia({reducedMotion:"reduce"});
    await reshadeToggle.click();
    await reshadeToggle.click();
    assert.equal(await history.count(), 1, "Reduced motion collapses without an exit frame");
    await p.emulateMedia({reducedMotion:"no-preference"});
    await toggle.click();
    await expect(first.locator("[data-version-id]")).toHaveCount(3);
    const release = first.locator('[data-version-id="release:mfg-test"]');
    await expect(p.getByRole("button", {name:"下载队列", exact:true})).toHaveCount(0);
    await release.locator(".component-name").click();
    await expect(drawer).toBeVisible();
    await drawer.getByRole("button", {name:"关闭详情"}).click();
    await expect(drawer).toHaveCount(0);
    const originalWidth = (
      await catalog.locator(".component-list").boundingBox()
    ).width;
    const reads = (await p.evaluate(() => window.qa.audit())).libraryReads;
    await release.locator(".component-status").click();
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText("2 KB", {exact:true}).first()).toBeVisible();
    const widths = await catalog.locator(".component-list").boundingBox();
    assert.ok(
      Math.abs(widths.width - originalWidth) < 2,
      "Opening the drawer preserves the full list width",
    );
    await expect.poll(async () => drawer.evaluate(el => Math.abs(el.getBoundingClientRect().right - el.closest(".page-slot").getBoundingClientRect().right))).toBeLessThan(2);
    await expect(drawer).toHaveAttribute("role", "dialog");
    await expect(drawer).toHaveAttribute("aria-modal", "true");
    assert.ok(await p.locator(".sidebar").evaluate(el => el.inert), "Background navigation is inert");
    const closeDetails = drawer.getByRole("button", { name: "关闭详情" });
    await closeDetails.focus();
    await p.keyboard.press("Shift+Tab");
    assert.ok(await p.evaluate(() => document.querySelector(".component-drawer")?.contains(document.activeElement)), "Shift+Tab remains inside the drawer");
    await p.keyboard.press("Tab");
    assert.ok(await closeDetails.evaluate(el => el === document.activeElement), "Tab wraps back to the first drawer control");
    await expect(drawer.locator('.component-support-badge[data-state="unsupported"]')).toHaveText("未验证");
    await expect(drawer.locator(".component-verdict")).toContainText("仅指 NeuralFrame");
    await expect(drawer.locator(".component-project-evidence")).toContainText(
      "RTX 30",
    );
    await expect(
      drawer.getByRole("heading", { name: "支持范围与测试记录", exact: true }),
    ).toBeVisible();
    await expect(
      drawer.locator(".component-detail-section summary"),
    ).toHaveCount(0);
    await expect(
      drawer.locator(".component-project-links .source-link").first(),
    ).toBeVisible();
    const cachedState = await release.locator(".component-status").innerText();
    await drawer.getByRole("button", { name: "下载入库", exact: true }).click();
    await p.waitForFunction(
      () => window.qa.audit().libraryDownload === "mfg-test",
    );
    await expect(release.locator(".component-status")).toHaveText(cachedState);
    await p.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    assert.ok(
      await release
        .locator(".component-status")
        .evaluate((el) => el === document.activeElement),
      "Focus returns to the invoking row",
    );
    await p.emulateMedia({ reducedMotion: "no-preference" });
    const slowMotion = await p.addStyleTag({content: ".component-drawer { transition-duration: 2s !important; }"});
    await release.locator(".component-status").click();
    const interrupted = await drawer.evaluate(async el => {
      const transition = () => el.getAnimations().find(a => a.transitionProperty === "transform");
      const offset = () => new DOMMatrix(getComputedStyle(el).transform).m41;
      const entry = transition();
      if (!entry) throw Error("Drawer entry transition is missing");
      entry.pause();
      await entry.ready;
      entry.currentTime = Number(entry.effect.getTiming().duration) / 4;
      const before = offset();
      el.querySelector(".component-drawer-close").click();
      await Promise.resolve();
      const exit = transition();
      if (!exit || exit === entry) throw Error("Closing did not reverse the drawer transition");
      // Compare the two transitions at the interruption, independent of runner frame rate.
      exit.pause();
      exit.currentTime = 0;
      const after = offset();
      exit.play();
      return {before, after, width:el.clientWidth};
    });
    assert.ok(interrupted.before > 0 && interrupted.before < interrupted.width, "Interrupted a partially open drawer");
    assert.ok(Math.abs(interrupted.after - interrupted.before) < 2, "Closing during entry preserves the drawer's position: " + JSON.stringify(interrupted));
    await expect(drawer).toHaveCount(0);
    await slowMotion.evaluate(el => el.remove());
    await p.emulateMedia({ reducedMotion: "reduce" });
    await release.locator(".component-status").click();
    assert.equal(await drawer.evaluate(el => el.getAnimations().length), 0, "Reduced motion opens without a slide");
    await p.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await p.emulateMedia({ reducedMotion: null });
    assert.ok(
      Math.abs(
        (await catalog.locator(".component-list").boundingBox()).width -
          originalWidth,
      ) < 2,
      "Closing restores full list width",
    );
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await catalog.getByRole("searchbox", { name: "搜索组件" }).fill("1.9.0");
    await expect(catalog.locator("[data-version-id]")).toHaveCount(1);
    await release.locator(".component-status").click();
    await drawer.getByRole("button", { name: "关闭详情" }).click();
    await expect(drawer).toHaveCount(0);
    await expect(
      catalog.getByRole("searchbox", { name: "搜索组件" }),
    ).toHaveValue("1.9.0");
    await catalog.getByRole("searchbox", { name: "搜索组件" }).fill("");
    await page.evaluate((el) => (el.scrollTop = 180));
    const before = await page.evaluate((el) => el.scrollTop);
    const scrolledTrigger = first.locator(".component-status").first();
    await scrolledTrigger.evaluate((el) => el.click());
    await expect(drawer).toBeVisible();
    await p.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(scrolledTrigger).toBeFocused();
    assert.ok(
      Math.abs((await page.evaluate((el) => el.scrollTop)) - before) < 3,
      "Closing preserves the list scroll offset",
    );
    await page.evaluate((el) => (el.scrollTop = 0));
    await release.locator(".component-status").click();
    await expect(
      drawer.getByRole("button", { name: "下载入库", exact: true }),
    ).toBeInViewport();
    if (output)
      await p.screenshot({
        path: path.join(output, "component-panel-desktop.png"),
        animations: "disabled",
      });
    await p.setViewportSize({ width: 960, height: 800 });
    await p.evaluate(() => (document.documentElement.dataset.theme = "light"));
    const fit = await drawer.evaluate((el) => ({
      w: el.clientWidth,
      scroll: el.scrollWidth,
    }));
    assert.ok(fit.scroll <= fit.w + 1, JSON.stringify(fit));
    await expect(
      drawer.getByRole("button", { name: "关闭详情" }),
    ).toBeInViewport();
    await expect(
      drawer.getByRole("button", { name: "下载入库", exact: true }),
    ).toBeInViewport();
    if (output)
      await p.screenshot({
        path: path.join(output, "component-panel-compact.png"),
        animations: "disabled",
      });
    assert.ok(
      (await p.evaluate(() => window.qa.audit())).libraryReads <= reads + 1,
      "Opening and filtering details do not reread the library",
    );
    await drawer.getByRole("button", { name: "关闭详情" }).click();
    await expect(drawer).toHaveCount(0);
    await release.locator(".component-status").click();
    assert.ok(await p.locator(".sidebar").evaluate(el => el.inert), "Modal drawer keeps background navigation inert");
    await drawer.getByRole("button", { name: "关闭详情" }).click();
    await expect(drawer).toHaveCount(0);
    assert.ok(!(await p.locator(".sidebar").evaluate(el => el.inert)), "Closing restores background navigation");
    await p
      .getByRole("navigation")
      .getByRole("button", { name: "设置", exact: true })
      .click();
    await p.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await p.getByRole("combobox", { name: "语言", exact: true }).click();
    await p.getByRole("option", { name: "English", exact: true }).click();
    await p.waitForFunction(() => window.qa.audit().language === "en");
    await p
      .getByRole("navigation")
      .getByRole("button", { name: "Components", exact: true })
      .click();
    await release.locator(".component-status").click();
    await expect(
      drawer.getByRole("heading", {
        name: "NeuralFrame support",
        exact: true,
      }),
    ).toBeVisible();
    const englishFit = await drawer.evaluate((el) => ({width:el.clientWidth,content:el.scrollWidth}));
    assert.ok(englishFit.content <= englishFit.width + 1, "English text fits the compact drawer");
    await expect(drawer.locator("footer").getByRole("button", {name:"Download to library",exact:true})).toBeInViewport();
    if (output) await p.screenshot({path:path.join(output,"component-panel-english.png"),animations:"disabled"});
    await drawer.getByRole("button", { name: "Close details", exact: true }).click();
    await expect(drawer).toHaveCount(0);
    assert.equal(
      (await p.evaluate(() => window.qa.audit())).requests.length,
      0,
      "Panel interactions never apply game settings",
    );
    assert.deepEqual(errors, []);
    console.log(
      "Component panel passed: distinct evidence/support/file states, history alignment, drawer layout/focus/scroll, filtering, download isolation and compact layout.",
    );
  } finally {
    await close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
