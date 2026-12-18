const { launchFixture } = require('../test/fixtures/launch-electron.cjs');
const { expect } = require('@playwright/test');
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const output=process.env.NEURALFRAME_QA_OUT;if(output)fs.mkdirSync(output,{recursive:true});

async function verifyLargeType() {
  const {app,close}=await launchFixture({main:path.resolve(__dirname,'../test/fixtures/neuralframe-flow-main.cjs'),
    env:{NEURALFRAME_QA_LANGUAGE:'en'}});
  try {
    const page=await app.firstWindow();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('console',message=>{if(message.type()==='error') errors.push(message.text());});
    page.setDefaultTimeout(8000);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].showInactive());
    await page.setViewportSize({width:960,height:640});
    const nav=page.getByRole('navigation');
    const appliedScale = () => page.evaluate(() => document.documentElement.style.getPropertyValue('--user-font-size'));
    // Boot persists its initial scale. Seed the reload only after that write has completed.
    await expect.poll(appliedScale).toBe('14px');
    const sizes=async value=>{
      await page.evaluate(size=>localStorage.setItem('neuralframe.fontScale',String(size)),value);
      await page.reload();
      await expect.poll(appliedScale).toBe(value+'px');
      await expect(nav).toHaveAttribute('data-pill-ready','true');
      await nav.getByRole('button',{name:'Overlay',exact:true}).click();
      const labels=[page.locator('.overlay-intro p'),page.locator('.overlay-connection-hint')];
      for(const label of labels)await expect(label).toBeVisible();
      const fontSize=label=>label.evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
      const measured=await Promise.all(labels.map(fontSize));
      await page.getByRole('button',{name:'Interactive preview',exact:true}).click();
      const note=page.locator('.overlay-preview-modal').getByText('Changes apply in preview only',{exact:true});
      await expect(note).toBeVisible();
      measured.push(await fontSize(note));
      await page.keyboard.press('Escape');
      await expect(note).toHaveCount(0);
      return measured;
    };
    const small=await sizes(12), large=await sizes(18);
    assert.ok(large.every((px,i)=>px>small[i]*1.4),JSON.stringify({small,large}));
    await page.evaluate(async()=>{
      const game='D:\\QA\\Game';
      await window.lab.install(game, game+'\\game.exe', 'native', 'auto', 'route-plan');
      window.qa.setReceiptExe('game.exe');
    });
    await nav.getByRole('button',{name:'Games',exact:true}).click();
    await page.getByRole('tab',{name:'Compatibility & VRAM',exact:true}).click();
    await page.getByRole('tabpanel').getByRole('button',{name:'Recheck',exact:true}).click();
    await page.getByRole('tab',{name:'Graphics & frame generation',exact:true}).click();
    const strip=page.locator('.tabs-capsule');
    const runtimeTab=page.getByRole('tab',{name:'Runtime diagnostics',exact:true});
    const outputLink=page.locator('.deployment-verification').getByRole('button',{name:/^Output/});
    // Full 18px English UI fits a 960px window. Exercise auto-reveal below that limit.
    await expect.poll(()=>strip.evaluate(el=>el.scrollWidth-el.clientWidth)).toBe(0);
    await page.setViewportSize({width:600,height:700});
    const selectedTabInStrip=()=>runtimeTab.evaluate(el=>{
      const strip=el.parentElement, box=el.getBoundingClientRect(), viewport=strip.getBoundingClientRect();
      return strip.scrollWidth>strip.clientWidth && strip.scrollLeft>0 &&
        getComputedStyle(strip,'::-webkit-scrollbar').display!=='none' &&
        box.left>=viewport.left && box.right<=viewport.left+strip.clientLeft+strip.clientWidth+1;
    });
    for (let jump=0;jump<2;jump++) {
      // Repeat while already on the diagnostics tab after browsing the strip manually.
      await strip.evaluate(el=>{el.scrollLeft=0;});
      await outputLink.click();
      await expect(runtimeTab).toHaveAttribute('aria-selected','true');
      await expect(page.locator('[data-verification-target="output"]')).toBeFocused();
      await expect.poll(selectedTabInStrip).toBe(true);
    }
    await page.setViewportSize({width:1440,height:850});
    await expect.poll(()=>strip.evaluate(el=>el.scrollWidth-el.clientWidth)).toBe(0);
    await page.setViewportSize({width:600,height:700});
    await expect.poll(selectedTabInStrip).toBe(true);
    await page.setViewportSize({width:960,height:640});
    await expect.poll(()=>strip.evaluate(el=>el.scrollWidth-el.clientWidth)).toBe(0);
    if(output)await page.screenshot({path:path.join(output,'game-verification-output-960.png'),animations:'disabled'});
    await runtimeTab.press('Home');
    await expect(page.getByRole('tab',{name:'Graphics & frame generation',exact:true})).toBeFocused();
    await page.getByRole('radiogroup',{name:'Frame multiplier',exact:true}).getByRole('radio',{name:/^3×/}).click();
    const footer=page.locator('.apply-bar'), status=footer.locator('.apply-scope > span').first();
    const presets=footer.getByRole('button',{name:'Configuration presets',exact:true});
    await expect(footer.getByRole('button',{name:'Review & apply',exact:true})).toBeEnabled();
    await expect(status).toHaveText('1 pending change');
    const verification=page.locator('.deployment-verification');
    const [headingBox, verificationBox]=await Promise.all([page.locator('.game-overview').boundingBox(),verification.boundingBox()]);
    assert.ok(headingBox && verificationBox && Math.abs(headingBox.x-verificationBox.x)<=1,'verification aligns to the game header');
    assert.ok(await verification.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'verification wraps at the larger English font size');
    assert.ok(await status.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'pending change count fits next to the primary action');
    const target=page.locator('.apply-target bdi');
    await expect(target).toHaveText('game.exe');
    assert.ok(await target.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'short executable name fits at 18px in English');
    const buttons=page.locator('.apply-bar button:visible');
    for(const button of await buttons.all())await expect(button).toBeInViewport();
    if(output)await page.screenshot({path:path.join(output,'game-en-18-draft-960.png'),animations:'disabled'});
    await expect(presets).toHaveCount(0);
    const more=footer.getByRole('button',{name:'More actions',exact:true});
    await more.press('ArrowDown');await expect(presets).toBeFocused();
    await page.keyboard.press('Enter');
    const presetDialog=page.getByRole('dialog',{name:'Local configuration presets'});
    await expect(presetDialog.getByRole('textbox',{name:'Preset name'})).toBeFocused();
    await page.keyboard.press('Escape');await expect(more).toBeFocused();
    await page.setViewportSize({width:1440,height:850});
    await expect(footer.locator(':scope > div > button').filter({hasText:'Configuration presets'})).toBeVisible();
    await require('./qa-surface-motion.cjs')(app,page,output);
    await expect(page.locator('vite-error-overlay')).toHaveCount(0);
    assert.deepEqual(errors,[]);
  } finally {await close();}
}

async function verifySafeGraphics() {
  const {app, close} = await launchFixture({env:{NEURALFRAME_QA_SAFE_GRAPHICS:'1'}});
  try {
    const page = await app.firstWindow();
    await page.addInitScript(() => {
      window.qaGLRequests = 0;
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(kind, ...args) {
        if (kind === "webgl2" || kind === "webgl") window.qaGLRequests++;
        return getContext.call(this, kind, ...args);
      };
    });
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].showInactive());
    await page.reload();
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.setViewportSize({width:960,height:640});
    const root = page.locator('html');
    await expect(root).toHaveAttribute('data-safe-graphics','true');
    const search = page.getByRole('searchbox',{name:'搜索游戏'});
    await search.fill('Workflow');
    await expect(page.locator('.library-search')).toHaveCSS('backdrop-filter','none');
    await search.press('Escape');
    await expect(search).toHaveValue('');
    await expect(page.locator('.home-segments .segment-thumb')).toHaveCSS('transition-duration','0s');
    await search.click();
    await page.locator('.home-segments button').last().click();
    await expect(page.locator('.liquid-canvas')).toHaveCount(0);
    assert.equal(await page.evaluate(() => window.qaGLRequests), 0, "Compatibility mode never requests a GL context");
  } finally { await close(); }
}

async function verifyWideWindow() {
  const {app,close}=await launchFixture();
  try {
    const page=await app.firstWindow();
    await page.emulateMedia({reducedMotion:'reduce'});
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].showInactive());
    const nav=page.getByRole('navigation');
    async function aligned(selector) {
      const item=page.locator(selector).first();
      await expect(item).toBeVisible();
      const edges=await item.evaluate(el=>{
        const container=el.closest('.game-detail') || el.closest('.app-content');
        const outer=container.getBoundingClientRect(),box=el.getBoundingClientRect();
        const gutter=parseFloat(getComputedStyle(document.querySelector('.app-content')).getPropertyValue('--page-gutter')) || 24;
        return [box.left-outer.left,outer.right-box.right,gutter,el.scrollWidth-el.clientWidth].map(Math.round);
      });
      const [left,right,inset,overflow]=edges;
      assert.ok(Math.abs(left-inset)<=1 && Math.abs(right-inset)<=1 && overflow<=1,
        selector+' must align with both header edges without horizontal scrolling: '+edges);
    }
    // The user's 2560px monitor at 150% scale, then an unscaled desktop.
    for (const [name,items] of [
      ['首页',['.home-tools','.home-panels']],['组件',['.component-catalog']],
      ['附加组件',['.addon-list']],['叠加层',['.overlay-workbench']],['历史',['.history-page > .section-toolbar']],
      ['设置',['.settings-tabs','.settings-panel:not([hidden]) .settings-table']],
      ['游戏',['.game-overview','.game-tab-content']],
    ]) {
      await nav.getByRole('button',{name,exact:true}).click();
      for (const width of [1707,2560]) {
        await page.setViewportSize({width,height:1020});
        for (const selector of items) await aligned(selector);
      }
    }
  } finally { await close(); }
}

async function verifyHomeCards() {
  const { app, close } = await launchFixture({env:{NEURALFRAME_QA_PAUSE_LIBRARY:'1', NEURALFRAME_QA_PAUSE_SCANS:'1'}});
  try {
    const page = await app.firstWindow();
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].showInactive());
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.evaluate(() => {
      const cover = (width, height) => 'data:image/svg+xml,' + encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
          <rect width="100%" height="100%" fill="#182f42"/>
          <g fill="lime"><rect width="100%" height="10%"/><rect y="90%" width="100%" height="10%"/></g>
          <rect x="84%" y="45%" width="4%" height="10%" fill="magenta"/>
        </svg>`);
      const artwork = [
        {tile:cover(460,215)},              // Store header, as used by The Witcher 3.
        {hero:cover(1920,620)},             // Steam hero fallback, as used by Stellar Blade.
        {poster:{url:cover(60,90), custom:true}},
        {tile:cover(160,90)},
      ];
      const games = Array.from({length:126}, (_, i) => ({
        key:'card-' + i, name:'Card ' + i, dir:i ? 'D:\\QA\\Card' + i : 'D:\\QA\\Game', launcher:'Steam',
        favorite:i < 30, searchAliases:i === 125 ? ['别名测试'] : [], cached:{ok:true, api:'DX11'}, ...artwork[i % artwork.length],
      }));
      window.qa.setLibraryGames(games);
      window.qa.setRecents(games.slice(0, 12).map((game, i) => ({dir:game.dir, at:Date.now() - i * 60000, route:'feeder'})));
      window.qa.finishLibrary();
    });
    const card = page.getByRole('article', {name:'Card 0', exact:true});
    const favorites = page.locator('.home-favorites');
    const recent = page.locator('.home-recent');
    const nav = page.getByRole('navigation');
    const home = nav.getByRole('button', {name:'首页', exact:true});
    const scroll = el => el.scrollTop;
    await page.setViewportSize({width:1440, height:640});
    await expect(favorites.getByRole('article')).toHaveCount(30);
    await expect(recent.getByRole('button')).toHaveCount(8);
    await expect(page.locator('.home-continue')).toContainText('Feeder + ReShade');
    await expect(recent.getByText('Card 0', {exact:true})).toHaveCount(0);
    await recent.evaluate(el => { el.scrollTop = 80; });
    assert.ok(await recent.evaluate(scroll) > 0);
    assert.equal(await favorites.evaluate(scroll), 0);
    await page.setViewportSize({width:960,height:640});
    const recentTab = page.getByRole('radio', {name:/最近配置/});
    const favoriteTab = page.getByRole('radio', {name:/收藏/});
    const from = await recentTab.boundingBox(), to = await favoriteTab.boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {steps:12});
    await page.mouse.up();
    await expect(favoriteTab).toBeChecked();
    await favorites.evaluate(el => { el.scrollTop = 104; });
    await favoriteTab.press('ArrowLeft');
    await expect(recentTab).toBeFocused();
    await expect(recent).toBeVisible();
    await favoriteTab.click();
    assert.equal(await favorites.evaluate(scroll), 104);
    for (const width of [540,420]) {
      await page.setViewportSize({width,height:640});
      assert.ok(await page.locator('.home-page').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Home fits at ' + width);
      await expect(favoriteTab).toBeInViewport();
      await expect(page.getByRole('searchbox',{name:'搜索游戏'})).toBeInViewport();
    }
    await page.setViewportSize({width:1440,height:900});
    await favorites.evaluate(el => { el.scrollTop = 0; });
    const search = page.getByRole('searchbox',{name:'搜索游戏'});
    await search.click();
    await expect(search.locator('..')).toHaveCSS('outline-style','none');
    await search.fill('no game matches this');
    await expect(page.getByText('没有匹配的游戏',{exact:true})).toBeVisible();
    await search.press('Escape');
    await page.getByRole('button',{name:'继续配置',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Card 0',exact:true})).toBeVisible();
    await home.click();
    await recent.getByRole('button',{name:/Card 8/}).click();
    await expect(page.getByRole('heading',{name:'Card 8',exact:true})).toBeVisible();
    await home.click();
    await search.fill('别名测试');
    await expect(page.locator('.home-results button')).toHaveCount(1);
    await expect(page.locator('.home-results button')).toContainText('别名测试');
    await search.dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true,keyCode:229});
    await expect(page.locator('.home-results')).toBeVisible();
    await expect(search).toBeFocused();
    await search.press('Enter');
    const localized=page.getByRole('heading',{name:'别名测试',exact:true});
    await expect(localized).toBeVisible();
    await expect(localized).toHaveAttribute('title','Card 125');
    await search.fill('Card 125');
    await expect(page.locator('.game-row strong')).toHaveText('别名测试');
    await home.click();
    await page.getByRole('button',{name:'查看全部游戏（126）'}).click();
    await expect(page.locator('.game-list .list-count')).toHaveText('显示 126 / 126');
    await home.click();
    const visibleImage = card.locator('img').last();
    const beforeRefresh = await visibleImage.elementHandle();
    await page.evaluate(() => window.qa.holdLibraryRead());
    await page.getByRole('button',{name:'扫描游戏库',exact:true}).click();
    await expect(page.getByRole('button',{name:'正在扫描游戏库…'})).toHaveAttribute('aria-busy','true');
    await expect(visibleImage).toBeVisible();
    await page.evaluate(() => window.qa.finishLibrary());
    await expect(page.getByRole('button',{name:'扫描游戏库',exact:true})).toBeEnabled();
    assert.ok(await visibleImage.evaluate((image, old) => image === old, beforeRefresh), 'Refresh keeps the mounted cover');
    for (const index of [0,1,2]) {
      const cover = page.getByRole('article', {name:'Card ' + index, exact:true}).locator('.card-cover');
      await cover.locator('img').evaluate(img => img.decode());
      await expect(cover.locator('img')).toHaveCSS('opacity', '1');
      const png = await cover.screenshot({scale:'css'});
      const paint = await app.evaluate(({nativeImage}, encoded) => {
        const image = nativeImage.createFromBuffer(Buffer.from(encoded, 'base64'));
        const {width, height} = image.getSize();
        const edges = [4, height - 5].map(y =>
          [...image.crop({x:Math.floor(width / 2), y, width:1, height:1}).toBitmap().subarray(0,3)]);
        const middle = image.crop({x:0, y:Math.floor(height / 2), width, height:1}).toBitmap();
        const rightSubject = middle.some((blue, i) => i % 4 === 0 && Math.min(blue, middle[i+2]) - middle[i+1] > 100);
        return {edges, rightSubject};
      }, png.toString('base64'));
      assert.ok(paint.edges.every(([b,g,r]) => g - Math.max(b,r) > 85), 'Green artwork reaches both edges through the cover gradient: ' + JSON.stringify(paint.edges));
      if (index === 1) assert.ok(paint.rightSubject, 'The wide Steam hero keeps the right-side subject in frame');
      if (index === 2) assert.ok(await cover.locator('img').evaluate(img => {
        const rect = img.getBoundingClientRect();
        return Math.abs(rect.width / rect.height - img.naturalWidth / img.naturalHeight) < 0.01;
      }), 'The portrait keeps its original proportions');
      await expect(cover.locator('.card-backdrop')).toHaveCount(index === 2 ? 1 : 0);
    }
    const api = card.getByRole('button', {name:/检测图形 API/});
    const other = page.getByRole('article', {name:'Card 1', exact:true}).locator('.card-api');
    const image = await card.locator('img').elementHandle();
    await api.click();
    await expect(api).toHaveAttribute('aria-busy','true');
    await expect(api).toHaveCSS('opacity','1');
    await expect(api).toBeFocused();
    await expect(api).toHaveText('DirectX 11');
    await expect(other).toBeEnabled();
    await expect(card.locator('.card-actions button:disabled')).toHaveCount(0);
    await api.press('Enter');
    await other.click();
    await expect(other).toHaveAttribute('aria-busy','true');
    assert.equal(await page.evaluate(() => window.qa.audit().scans), 2);
    await page.evaluate(() => window.qa.finishDiscovery());
    await expect(api).toHaveText('DirectX 12');
    await expect(other).toHaveText('DirectX 12');
    await expect(api).toBeEnabled();
    assert.ok(await card.locator('img').evaluate((current, original) => current === original, image));
    await card.getByRole('button',{name:'Card 0',exact:true}).click();
    for (const name of ['神经渲染配置','多帧生成配置']) {
      const panel = page.getByRole('region', {name, exact:true});
      await expect(panel).toBeVisible();
      assert.ok(await panel.evaluate(el => {
        const style = getComputedStyle(el);
        return style.borderTopWidth === style.borderLeftWidth && style.borderTopColor === style.borderLeftColor;
      }), name + ' should have a uniform border');
    }
    await verifyGameFooter(page);
    await home.click();
    await page.evaluate(async () => {
      window.qa.setRecents([]);
      window.qa.setLibraryGames((await window.lab.library()).map(game => ({...game, favorite:false})));
    });
    await page.getByRole('button',{name:'扫描游戏库',exact:true}).click();
    await expect(page.getByRole('heading',{name:'选择游戏开始配置'})).toBeVisible();
    await expect(recent.getByRole('button')).toHaveCount(0);
    await page.getByRole('radio',{name:/收藏/}).click();
    await expect(favorites.getByText('在游戏页点击星标，即可在这里快速打开。')).toBeVisible();
    await page.evaluate(() => window.qa.setLibraryGames([]));
    await page.getByRole('button',{name:'扫描游戏库',exact:true}).click();
    await expect(page.getByText('将游戏文件夹拖到这里',{exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'添加游戏',exact:true})).toBeEnabled();
  } finally { await close(); }
}

async function verifyGameFooter(page) {
  const count = page.locator('.game-list .list-count');
  const listFooter = page.locator('.game-list .list-footer');
  const footer = page.locator('.game-detail .apply-bar');
  const search = page.getByRole('searchbox', {name:'搜索游戏'});
  const aligned = async () => {
    const [left, right] = await Promise.all([listFooter.boundingBox(), footer.boundingBox()]);
    assert.ok(Math.abs(left.y - right.y) < 1 && Math.abs(left.height - right.height) < 1,
      'The list and editor footers share both edges');
    assert.ok(await listFooter.evaluate(el => {
      const box = el.getBoundingClientRect();
      return [...el.querySelectorAll('.list-count, .game-list-actions button')].every(child => {
        const rect = child.getBoundingClientRect();
        return !rect.width || (rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1 &&
          rect.left >= box.left - 1 && rect.right <= box.right + 1);
      });
    }), 'The count and game actions fit within their footer');
    assert.ok(await footer.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'All footer actions fit');
  };
  await expect(count).toHaveText('显示 126 / 126');
  await aligned();
  await page.setViewportSize({width:540, height:700});
  await search.click();
  await expect(search.locator('..')).toHaveCSS('outline-style','none');
  await search.fill('Card 0');
  await expect(count).toHaveText('显示 1 / 126');
  await aligned();
  const wrapped = await footer.boundingBox();
  await page.getByRole('tab', {name:'组件与版本', exact:true}).click();
  await footer.getByRole('button',{name:'更多操作'}).click();
  await expect(page.getByRole('button', {name:'导出诊断报告'})).toBeVisible();
  await page.keyboard.press('Escape');
  const afterTab = await footer.boundingBox();
  assert.ok(afterTab.height <= wrapped.height + 1,
    `The shared row does not grow when the tab changes its actions (${wrapped.height} -> ${afterTab.height})`);
  await aligned();
}

async function verifyInstalledFilter(page) {
 const nav=page.getByRole('navigation');
 const home=nav.getByRole('button',{name:'首页',exact:true});
 const games=nav.getByRole('button',{name:'游戏',exact:true});
 await home.click();
 await page.evaluate(async()=>{
  const [sample]=await window.lab.library();
  const cached={ok:true,api:'DirectX 12',bitness:64,addon:true,dlss:'310.9.1.0'};
  window.qa.setLibraryGames([
   {...sample,name:'Matching add-on',cached},
   {...sample,key:'older',dir:'D:\\QA\\Older',name:'Older add-on',cached:{...cached,dlss:'310.8.0.0'}},
   {...sample,key:'managed',dir:'D:\\QA\\Managed',name:'Managed game',cached:{...cached,addon:false,managed:true}},
  ]);
 });
 await page.getByRole('button',{name:'扫描游戏库',exact:true}).click();
 await games.click();
 const list=page.locator('.game-list');
 const match=list.getByRole('button',{name:/Matching add-on/});
 const older=list.getByRole('button',{name:/Older add-on/});
 const managed=list.getByRole('button',{name:/Managed game/});
 await expect(match.locator('small')).toContainText('已部署');
 await expect(older.locator('small')).not.toContainText('已部署');
 const toggle=list.getByRole('button',{name:'筛选游戏'});
 await toggle.click();
 await list.getByRole('combobox',{name:'DLSS 状态'}).click();
 await page.getByRole('option',{name:'已安装',exact:true}).click();
 await expect(match).toBeVisible();await expect(managed).toBeVisible();await expect(older).toHaveCount(0);
 await home.click();await page.evaluate(()=>window.qa.setBundledDlssVersion(null));await games.click();
 await expect(match).toHaveCount(0);await expect(managed).toBeVisible();
 await home.click();await page.evaluate(()=>window.qa.setBundledDlssVersion('310.8.0.0'));await games.click();
 await expect(older.locator('small')).toContainText('已部署');
 await expect(match).toHaveCount(0);await expect(managed).toBeVisible();
 await list.getByRole('button',{name:'清除筛选',exact:true}).click();await toggle.click();
}

async function verifyFilteredListKeyboard(page) {
  const nav = page.getByRole('navigation');
  await page.setViewportSize({width:1130, height:650});
  await nav.getByRole('button', {name:'首页', exact:true}).click();
  await page.evaluate(async () => {
    const [sample] = await window.lab.library();
    window.qa.setLibraryGames(Array.from({length:48}, (_, i) => ({
      ...sample, key:'keyboard-' + i, name:'Game ' + (i + 1),
      dir:i === 21 ? '/qa/Arena' : i === 22 ? '/qa/arena' : 'D:\\QA\\Keyboard' + i,
      cached:{ok:true, api:'DirectX 12', dlss:'3.1', hasDlss:true, addon:false},
    })));
  });
  await page.getByRole('button', {name:'扫描游戏库', exact:true}).click();
  await nav.getByRole('button', {name:'游戏', exact:true}).click();
  const list = page.locator('.game-list');
  await expect(list.locator('.game-row')).toHaveCount(48);
  const filter = list.getByRole('button', {name:'筛选游戏'});
  await filter.click();
  await list.getByRole('button', {name:'DirectX 12 · 48', exact:true}).click();
  await list.getByRole('combobox', {name:'DLSS 状态'}).click();
  await page.getByRole('option', {name:'DLSS 3.1', exact:true}).click();
  await list.getByRole('combobox', {name:'附加组件筛选'}).click();
  await page.getByRole('option', {name:'无附加组件', exact:true}).click();
  await filter.click();
  const chips = list.locator('.game-active-filters button');
  await expect(chips).toHaveCount(4);
  assert.ok(await chips.evaluateAll(items => items.at(-1).offsetTop > items[0].offsetTop), 'Active filters wrap onto a second line');

  const search = list.getByRole('searchbox',{name:'搜索游戏'});
  await search.fill('Game 30');
  await search.press('ArrowDown');
  await expect(list.getByRole('button',{name:/^Game 30\b/})).toBeFocused();
  await search.press('Enter');
  await expect(page.getByRole('heading',{name:'Game 30',exact:true})).toBeVisible();
  await search.press('Escape');
  await list.getByRole('button', {name:/^Game 30\b/}).click();
  for (let index = 29; index >= 22; index--) {
    await page.keyboard.press('ArrowUp');
    const row = list.getByRole('button', {name:new RegExp('^Game ' + index + '\\b')});
    await expect(row).toBeFocused();
    const clearOfHeader = await row.evaluate(el => {
      const header = el.closest('.game-list').querySelector('.game-search-bar');
      return el.querySelector('strong').getBoundingClientRect().top >= header.getBoundingClientRect().bottom;
    });
    assert.ok(clearOfHeader, 'The focused game name must be visible below the wrapped filters: Game ' + index);
  }
  await expect(page.getByRole('heading', {name:'Game 22', exact:true})).toBeVisible();
  if (output) await page.screenshot({path:path.join(output,'keyboard-filtered-list.png'),animations:'disabled'});
  const log = page.getByRole('region', {name:'本次操作日志', exact:true});
  await log.getByRole('button', {name:/本次操作日志/}).click();
  await page.evaluate(() => {
    window.qa.emitJob({dir:'/qa/arena', code:'restored', params:{rel:'other-game.dll'}});
    window.qa.emitJob({dir:'/qa/Arena', code:'restored', params:{rel:'selected-game.dll'}});
  });
  await expect(log.locator('.session-log-file').filter({hasText:/^selected-game\.dll$/})).toBeVisible();
  await expect(log.getByText('other-game.dll', {exact:true})).toHaveCount(0);
}

async function verifyLinuxDownloadCancellation() {
 const {app,close}=await launchFixture({env:{NEURALFRAME_QA_SOFTWARE_UPDATE:'linux'}});
 try {
  const page=await app.firstWindow();
  await page.getByRole('button',{name:'发现新版本 0.1.4'}).click();
  const modal=page.getByRole('dialog',{name:'软件更新'});
  await modal.getByRole('button',{name:'下载更新'}).click();
  await modal.getByRole('button',{name:'取消下载'}).click();
  await expect(modal.getByRole('alert')).toContainText('已取消下载');
  await modal.getByRole('button',{name:'下载更新'}).click();
  await expect(modal.getByRole('progressbar')).toHaveAttribute('value','1048576');
  await page.evaluate(()=>window.qa.finishSoftwareDownload());
  await expect(modal.getByRole('button',{name:'安装并重启'})).toBeEnabled();
 } finally { await close(); }
}

(async()=>{await verifyLargeType();
 if(process.argv.includes('--large-type-only')) return;
 await verifyLinuxDownloadCancellation();
 await verifySafeGraphics();
 await verifyWideWindow();
 await verifyHomeCards();
 const { app, close } = await launchFixture({ env: { NEURALFRAME_QA_SOFTWARE_UPDATE:'1', NEURALFRAME_QA_PAUSE_SCANS: '1', NEURALFRAME_QA_BATCH_MANUAL: '1' } });try{
 const p=await app.firstWindow();p.setDefaultTimeout(15000);const errors=[];p.on('pageerror',error=>errors.push(error.message));
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].show());
 const dir='D:\\QA\\Game';
 await p.evaluate(dir=>window.qa.setGraphicsEvidence(dir,{hasXeMfgDx12Upscaler:true,hasNativeDlss:true,hasNativeFg:true,hasNativeDlssFg:true}),dir);
 const nav=p.getByRole('navigation');await nav.getByRole('button',{name:'游戏',exact:true}).click();
 assert.equal(await nav.getByRole('button',{name:/折叠侧栏|展开侧栏/}).count(),0);
 await expect(nav.getByText('游戏',{exact:true})).toBeVisible();
 const separator=p.getByRole('separator',{name:'调整游戏列表宽度'});await separator.focus();const before=Number(await separator.getAttribute('aria-valuenow'));
 await p.keyboard.press('ArrowRight');assert.equal(Number(await separator.getAttribute('aria-valuenow')),Math.min(520,before+16));
 assert.equal(await p.evaluate(()=>localStorage.getItem('neuralframe.gameListWidth')),String(Math.min(520,before+16)));
 await nav.getByRole('button',{name:'设置',exact:true}).click();const font=p.getByRole('slider',{name:'界面字体大小'});
 const settings=p.locator('.settings-page');
 const tabs=settings.getByRole('tablist',{name:'设置分类'}), selected=settings.getByRole('tabpanel');
 const tab=name=>tabs.getByRole('tab',{name,exact:true});
 await expect(tab('界面外观')).toHaveAttribute('aria-selected','true');
 await expect(tabs.getByRole('tab')).toHaveCount(6);
 await expect(p.getByRole('button',{name:'关于 NeuralFrame'})).toHaveCount(0);
 for(const [name,control] of [
   ['窗口与启动','关闭窗口时保留托盘'],['游戏库与扫描','自动扫描其他磁盘'],['硬件信息','本机物理显卡'],
   ['数据与缓存','重置软件设置'],['软件更新','检查更新'],['界面外观','主题'],
 ]){
   await tab(name).click();await expect(tab(name)).toHaveAttribute('aria-selected','true');
   await expect(selected).toHaveCount(1);await expect(selected).toHaveAccessibleName(name);
   await expect(selected.getByText(control,{exact:true}).first()).toBeVisible();
 }
 await p.setViewportSize({width:720,height:375});await tab('游戏库与扫描').click();
 await selected.getByText('扫描来源与排除目录',{exact:true}).click();
 assert.ok(await selected.evaluate(el=>{el.scrollTop=el.scrollHeight;return el.scrollTop>0;}),'A long category scrolls independently');
 await tab('窗口与启动').click();assert.equal(await selected.evaluate(el=>el.scrollTop),0);
 await expect(tab('窗口与启动')).toBeInViewport();
 await p.setViewportSize({width:1280,height:900});await tab('界面外观').click();
 await tab('界面外观').press('ArrowRight');await expect(tab('窗口与启动')).toBeFocused();
 await expect(selected).toHaveAccessibleName('窗口与启动');
 await nav.getByRole('button',{name:'首页',exact:true}).click();
 await nav.getByRole('button',{name:'设置',exact:true}).click();await expect(selected).toHaveAccessibleName('窗口与启动');
 await p.getByRole('button',{name:'发现新版本 0.1.4'}).click();
 const release=p.getByRole('dialog',{name:'软件更新'});await expect(release).toContainText('v0.1.3');await expect(release).toContainText('QA release notes');
 await release.getByRole('button',{name:'下载更新'}).click();
 await release.getByRole('button',{name:'取消下载'}).click();
 await expect(release.getByRole('alert')).toContainText('已取消下载');
 await release.getByRole('button',{name:'下载更新'}).click();
 await expect(release.getByRole('progressbar')).toHaveAttribute('value','1048576');
 await release.getByRole('button',{name:'稍后再说'}).click();await expect(release).toHaveCount(0);
 await expect(selected).toHaveAccessibleName('软件更新');await tab('硬件信息').click();
 await nav.getByRole('button',{name:'首页',exact:true}).click();await p.getByRole('button',{name:'发现新版本 0.1.4'}).click();
 await expect(release.getByRole('progressbar')).toHaveAttribute('value','1048576');
 await p.evaluate(()=>window.qa.finishSoftwareDownload());await release.getByRole('button',{name:'打开安装程序'}).click();
 assert.equal(await p.evaluate(()=>window.qa.audit().openedSoftware),'NeuralFrame-0.1.4-Setup-x64.exe');
 await release.getByRole('button',{name:'稍后再说'}).click();
 await settings.getByRole('button',{name:'检查更新',exact:true}).click();await expect(release).toBeVisible();
 await release.getByRole('button',{name:'稍后再说'}).click();
 await tab('界面外观').click();
 await p.getByRole('combobox',{name:'语言',exact:true}).click();
 await p.getByRole('option',{name:'English',exact:true}).click();
 await p.evaluate(()=>window.qa.setUpdateApplyError('更新文件缺失或校验失败，请重新下载'));
 await p.getByRole('tab',{name:'Software updates',exact:true}).click();
 await p.getByRole('button',{name:'Check for updates',exact:true}).click();
 const englishRelease=p.getByRole('dialog',{name:'Software updates'});
 await englishRelease.getByRole('button',{name:'Open installer'}).click();
 await expect(englishRelease.getByRole('alert')).toHaveText('The update file is missing or failed verification. Download it again.');
 await englishRelease.getByRole('button',{name:'Later'}).click();
 await p.getByRole('tab',{name:'Appearance',exact:true}).click();
 await p.getByRole('combobox',{name:'Language',exact:true}).click();
 await p.getByRole('option',{name:'简体中文',exact:true}).click();
 const radii=await p.evaluate(()=>['setup-unavailable-routes','managed-update-item'].map(name=>{
   const card=document.createElement('div'); card.className=name; document.body.append(card);
   const radius=getComputedStyle(card).borderTopLeftRadius; card.remove(); return radius;
 }));
 const cardRadius=await p.locator('html').evaluate(el=>getComputedStyle(el).getPropertyValue('--radius').trim());
 assert.ok(parseFloat(cardRadius)>0);assert.deepEqual(radii,[cardRadius,cardRadius]);
 await font.focus();await p.keyboard.press('Home');for(let index=0;index<4;index++)await p.keyboard.press('ArrowRight');
 await expect(font).toHaveValue('16');assert.equal(await p.evaluate(()=>localStorage.getItem('neuralframe.fontScale')),'16');
 assert.equal(await p.evaluate(()=>document.documentElement.style.getPropertyValue('--user-font-size')),'16px');
 for(const width of [1440,960,720]){
   await p.setViewportSize({width,height:800});const theme=width===720?'深色':'浅色';
   const themePicker=settings.getByRole('combobox',{name:'主题',exact:true});
   await themePicker.click();await p.getByRole('option',{name:theme,exact:true}).click();
   await expect(themePicker).toHaveText(theme);
   await expect(p.locator('html')).toHaveAttribute('data-theme',width===720?'dark':'light');
   const aligned=await selected.evaluate(panel=>{
     const strip=panel.closest('.settings-page').querySelector('.settings-tabs').getBoundingClientRect();
     const heading=panel.querySelector('h2').getBoundingClientRect();
     return Math.abs(strip.left-heading.left)<=1 && Math.abs(strip.right-heading.right)<=panel.offsetWidth-panel.clientWidth+1;
   });
   assert.ok(aligned,'Settings content and categories share their responsive column');
   assert.ok(await selected.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'The selected page fits the viewport');
   await expect(font).toHaveValue('16');
   const dimensions=await p.evaluate(()=>({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));assert.ok(dimensions.scroll<=dimensions.client+1,JSON.stringify(dimensions));
   if(output)await p.screenshot({path:path.join(output,`alignment-settings-${width}.png`),animations:'disabled'});}
 await p.setViewportSize({width:1280,height:900});await nav.getByRole('button',{name:'游戏',exact:true}).click();
 const readsBeforePreset=await p.evaluate(()=>window.qa.audit().gameLibraryReads || 0);
 const presetButton=p.getByRole('button',{name:'配置预设',exact:true});await expect(presetButton).toBeEnabled();await presetButton.click();
 let dialog=p.getByRole('dialog',{name:'本地配置预设'});
 const presetName=dialog.getByRole('textbox',{name:'预设名称'}), save=dialog.getByRole('button',{name:'保存当前配置'});
 await expect(presetName).toBeFocused();await expect(save).toBeDisabled();
 await expect.poll(()=>p.evaluate(()=>window.qa.audit().selectionReads)).toBeGreaterThan(0);
 assert.equal(await p.evaluate(()=>window.qa.audit().gameLibraryReads || 0),readsBeforePreset,'Opening presets only reads the saved component choices');
 assert.ok(await presetName.evaluate(el=>{
   const style=getComputedStyle(el);
   return el.matches(':focus') && style.outlineStyle!=='none' && parseFloat(style.outlineWidth)>=1 &&
     style.outlineColor!=='rgba(0, 0, 0, 0)' && parseFloat(style.outlineOffset)<=0;
 }),'The focused preset name has a visible inset outline');
 const inputBox=await presetName.boundingBox(), saveBox=await save.boundingBox();
 assert.ok(Math.abs(inputBox.height-saveBox.height)<=1,'Preset name and save button align');
 await presetName.fill('QA quality');await expect(save).toBeEnabled();await presetName.press('Enter');await expect(save).toBeDisabled();
 const qualityRow=dialog.locator('.preset-row').filter({hasText:'QA quality'});
 const deleteQuality=qualityRow.getByRole('button',{name:'删除预设 QA quality'});
 const cancelDeletion=qualityRow.getByRole('button',{name:'取消',exact:true});
 await deleteQuality.click();
 await expect(cancelDeletion).toBeFocused();
 await p.keyboard.press('Escape');
 await expect(dialog).toBeVisible();
 await expect(deleteQuality).toBeFocused();
 await expect(qualityRow.getByRole('button',{name:'确认删除'})).toHaveCount(0);
 await deleteQuality.press('Enter');
 await expect(cancelDeletion).toBeFocused();
 await p.keyboard.press('Tab');
 await expect(dialog.getByRole('button',{name:'导入预设'})).toBeFocused();
 await p.keyboard.press('Escape');
 await expect(deleteQuality).toBeFocused();
 await p.keyboard.press('Escape');
 await expect(dialog).toHaveCount(0);
 await expect(presetButton).toBeFocused();
 await presetButton.click();
 await expect(dialog.getByText('QA quality',{exact:true})).toBeVisible();await dialog.getByRole('button',{name:'导出预设 QA quality'}).click();
 const exported=await p.evaluate(()=>window.qa.audit().presetExported);assert.equal(exported.name,'QA quality');assert.equal(JSON.stringify(exported).includes('D:\\QA'),false);
 await dialog.getByRole('button',{name:'关闭',exact:true}).click();await presetButton.click();dialog=p.getByRole('dialog',{name:'本地配置预设'});
 await dialog.getByRole('button',{name:'应用',exact:true}).click();await expect(dialog).toHaveCount(0);
 await presetButton.click();
 const importButton=dialog.getByRole('button',{name:'导入预设',exact:true});
 const importError=dialog.getByRole('alert');
 await p.setViewportSize({width:960,height:640});
 await p.evaluate(()=>window.qa.setPresetImportResult({ok:false,message:'预设格式或版本不受支持'}));
 await importButton.click();await expect(importError).toHaveText('预设格式或版本不受支持');
 await expect(importError).toBeInViewport();
 assert.ok(await importError.evaluate(el=>{
  const box=el.getBoundingClientRect();
  return el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
 }), 'The import error must be readable on the active native dialog');
 if(output)await p.screenshot({path:path.join(output,'preset-import-error.png'),animations:'disabled'});
 await p.evaluate(()=>window.qa.setPresetImportResult({ok:false,cancelled:true}));
 await importButton.click();await expect(importError).toHaveCount(0);
 await p.evaluate(value=>window.qa.setPresetImport({...value,route:'anr'}),exported);
 await importButton.click();await expect(importError).toHaveText('预设路线与当前游戏配置路线不一致');
 await p.evaluate(async value=>{await window.lab.componentPrepare();window.qa.setPresetImport(value);},
   {...exported,name:'Legacy x3',route:'streamline',settings:{draft:{mfgMode:'x3',hardwareProfile:'rtx40_desktop',
     neuralMode:'oct2026_faster',neuralModelId:'310.9.16-oct2026'}}});
 await importButton.click();await expect(importError).toHaveCount(0);
 await p.getByRole('button',{name:'仅导入预设',exact:true}).click();
 await dialog.locator('.preset-row').filter({hasText:'Legacy x3'}).getByRole('button',{name:'应用',exact:true}).click();
 await expect(p.getByRole('combobox',{name:'神经渲染模型',exact:true})).toHaveAttribute('data-value','310.8.SF-v2');
 await expect(p.getByRole('radiogroup',{name:'神经渲染',exact:true}).getByRole('radio',{name:/^启用/})).toBeChecked();
 await p.setViewportSize({width:1280,height:900});
 await p.getByRole('button',{name:'仅应用补帧设置',exact:true}).click();
 await p.getByRole('heading',{name:'应用前变更预览'}).waitFor();
 const legacyPatch=await p.evaluate(()=>window.qa.audit().requests.at(-1).patch);
 assert.equal(legacyPatch.mfgMode,'x3');assert.equal(legacyPatch.resourcePreset,'full');
 assert.equal(legacyPatch.runtimeStack,exported.settings.draft.runtimeStack);
 await p.getByRole('button',{name:'取消',exact:true}).click();
 const gameDirty=p.locator('.game-row.selected .game-row-dirty');
 await expect(gameDirty,'Cancelling the preview keeps the imported classic draft').toHaveCount(1);
 await p.locator('.apply-bar').getByRole('button',{name:'撤销',exact:true}).click();
 await expect(gameDirty).toHaveCount(0);
 await p.getByRole('button',{name:'批量扫描',exact:true}).click();dialog=p.getByRole('dialog',{name:'批量兼容性扫描'});
 await expect(dialog.getByRole('status')).toHaveText(/正在只读扫描 0 \/ 3 个游戏…/);await expect(dialog.locator('.batch-task-id')).toContainText('qa-batch-');await expect(dialog.getByRole('button',{name:'停止扫描',exact:true})).toBeEnabled();
 const reading=dialog.locator('.batch-progress-current');
 await expect(reading).toHaveText('正在读取：Workflow test');
 await p.evaluate(()=>window.qa.finishDiscovery());await p.waitForFunction(()=>window.qa.audit().scans>=3);
 await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 await p.evaluate(()=>{window.qa.finishBatch();window.qa.emitBatchRow();});
 await expect(dialog.locator('tbody tr')).toHaveCount(1);
 await expect(reading).toHaveText('正在读取：Unconfigured game');
 await dialog.getByRole('button',{name:'关闭报告',exact:true}).click();
 await p.getByRole('button',{name:'批量扫描',exact:true}).click();
 await expect(dialog.locator('tbody tr')).toHaveCount(1);
 await expect(reading).toHaveText('正在读取：Unconfigured game');
 await p.evaluate(()=>{window.qa.emitBatchRow();window.qa.emitBatchRow();});
 await expect(dialog.getByText(/扫描完成：3 个游戏/)).toBeVisible();await expect(dialog.locator('tbody tr')).toHaveCount(3);
 await expect(reading).toHaveCount(0);
 assert.equal(await p.evaluate(()=>window.qa.audit().batchCalls),1);
 const protectedRow=dialog.locator('tbody tr').nth(1);
 await expect(protectedRow).toContainText('game.exe');await expect(protectedRow).toContainText('检测到反作弊');
 await expect(protectedRow).toContainText('DirectX 12');await expect(protectedRow).toContainText('在 2 个候选程序中评估此程序');
 await expect(dialog.getByRole('columnheader',{name:'驱动补帧'})).toBeVisible();
 const driverRow=dialog.locator('tbody tr').nth(2);
 await expect(driverRow.getByRole('cell').nth(4)).toHaveText('—');await expect(driverRow.getByRole('cell').nth(5)).toContainText('RX 6000 系列需要独占全屏');
 for(const width of [1280,720]){
   await p.setViewportSize({width,height:800});await dialog.getByRole('button',{name:'导出完整报告'}).click();
   const menu=dialog.getByRole('menu');const bounds=await menu.boundingBox(),frame=await dialog.boundingBox();
   assert.ok(bounds.x>=frame.x && bounds.x+bounds.width<=frame.x+frame.width,'export choices fit within the dialog');
   if(output)await p.screenshot({path:path.join(output,'export-menu-'+width+'.png')});
   await menu.getByRole('menuitem',{name:'导出 CSV'}).click();assert.equal(await p.evaluate(()=>window.qa.audit().scanExported.format),'csv');
 }
 await p.setViewportSize({width:1280,height:900});
 const exportTrigger=dialog.getByRole('button',{name:'导出完整报告'});
 await exportTrigger.press('ArrowUp');await expect(dialog.getByRole('menuitem',{name:'导出 CSV'})).toBeFocused();
 await p.keyboard.press('Home');await expect(dialog.getByRole('menuitem',{name:'导出 JSON'})).toBeFocused();
 await p.keyboard.press('Escape');await expect(exportTrigger).toBeFocused();
 await dialog.getByRole('button',{name:'导出完整报告'}).click();await dialog.getByRole('menuitem',{name:'导出 JSON'}).click();const scan=await p.evaluate(()=>window.qa.audit().scanExported);assert.equal(scan.format,'json');assert.equal(scan.report.readOnly,true);assert.equal(JSON.stringify(scan.report).includes('D:\\QA'),false);
 await dialog.getByRole('button',{name:'关闭报告',exact:true}).click();
 await p.getByRole('radio',{name:/XeMFG 独立帧生成/}).click();
 const multiplier=p.getByRole('combobox',{name:'XeMFG 固定倍率'});
 const preview=p.getByRole('button',{name:'预览帧生成设置',exact:true});
 await multiplier.click();await p.getByRole('option',{name:'5×',exact:true}).click();
 await preview.click();await p.getByRole('button',{name:'确认应用',exact:true}).click();
 await expect(p.getByText('已保存的固定倍率').locator('+ dd')).toHaveText('5×');
 await presetButton.click();dialog=p.getByRole('dialog',{name:'本地配置预设'});
 await dialog.getByRole('textbox',{name:'预设名称'}).fill('Installed 5×');await dialog.getByRole('button',{name:'保存当前配置'}).click();
 const saved=dialog.locator('.preset-row').filter({hasText:'Installed 5×'});
 await saved.getByRole('button',{name:'导出预设 Installed 5×'}).click();
 const fixed=await p.evaluate(()=>window.qa.audit().presetExported);
 assert.deepEqual(fixed.settings,{graphics:{multiplier:5},components:{},componentsComplete:true});
 await saved.getByRole('button',{name:'应用',exact:true}).click();
 await expect(p.locator('.apply-bar')).toContainText('配置已读取');
 await expect(gameDirty,'Loading the installed XeMFG preset creates no new draft').toHaveCount(0);
 await p.evaluate(dir=>{window.qa.setGraphicsOnDisk(dir,{multiplier:3});window.qa.setComponentSelection(dir,{'dlss-sr':'qa-sr'});},dir);
 await p.locator('.apply-bar').getByRole('button',{name:'更多操作'}).click();await p.getByRole('button',{name:'重新检测文件'}).click();
 await expect(multiplier).toHaveAttribute('data-value','3');
 await presetButton.click();await saved.getByRole('button',{name:'应用',exact:true}).click();
 // The new on-disk SR choice differs from the complete preset. The review
 // must leave both the game and the editor untouched until it is accepted.
 const presetReview=p.getByRole('dialog',{name:'载入草稿前核对'});
 await expect(presetReview).toContainText('恢复默认选择');
 await expect(p.locator('[aria-label="XeMFG 固定倍率"][data-value]')).toHaveAttribute('data-value','3');
 await presetReview.getByRole('button',{name:'载入草稿',exact:true}).click();
 await expect(multiplier).toHaveAttribute('data-value','5');
 await preview.click();await p.getByRole('heading',{name:'应用前变更预览'}).waitFor();
 assert.deepEqual((await p.evaluate(()=>window.qa.audit().requests.at(-1).patch)).graphics,{multiplier:5});
 await p.getByRole('button',{name:'取消',exact:true}).click();
 await p.evaluate(()=>window.qa.setInventoryRows([
   {name:'nvngx_dlss.dll',rel:'Plugins/NVIDIA/nvngx_dlss.dll',present:true,version:'3.7.10.0',bitness:64,sha256:'b'.repeat(64),selectionTarget:true},
   {name:'nvngx_dlss.dll',rel:'Win32/nvngx_dlss.dll',present:true,version:'2.5.0.0',bitness:32,selectionTarget:true},
   {name:'sl.interposer.dll',rel:'Engine/Streamline/sl.interposer.dll',present:true,version:'2.4.0.0',bitness:64},
   {name:'libxess_fg.dll',rel:'Plugins/Intel/libxess_fg.dll',present:true,version:'3.0.0.0',sha256:'a'.repeat(64),routeSha256:'a'.repeat(64)},
 ]));
 await p.getByRole('tab',{name:'组件与版本'}).click();
 const toolbar=p.locator('[data-tab="components"] .section-toolbar').first();
 const more=toolbar.getByRole('button',{name:'更多操作'});await more.press('ArrowDown');
 const enabledMenuItems=toolbar.locator('.action-menu-items button:enabled');
 await expect(enabledMenuItems.first()).toBeFocused();await p.keyboard.press('End');await expect(enabledMenuItems.last()).toBeFocused();
 await p.keyboard.press('Escape');await expect(more).toBeFocused();await more.click();
 const rescan=toolbar.getByRole('button',{name:'重新检测文件'});
 const over=await rescan.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));});
 assert.ok(over,'the component menu item can be clicked inside the scroll area');
 if(output)await p.screenshot({path:path.join(output,'component-menu.png')});
 const reads=await p.evaluate(()=>window.qa.audit().gameLibraryReads);await rescan.click();
 await p.waitForFunction(previous=>window.qa.audit().gameLibraryReads>previous,reads);
 await p.getByText('自定义组件版本',{exact:true}).click();
 await expect(p.getByRole('combobox',{name:'DLSS 超分辨率'})).toHaveAttribute('data-value','');
 await p.getByRole('combobox',{name:'DLSS 超分辨率'}).click();await p.getByRole('option',{name:'3.7.10 · example/sr-only',exact:true}).click();
 await p.getByRole('button',{name:'2 个文件位置'}).click();
 const x64=p.getByRole('row').filter({hasText:'Plugins/NVIDIA/nvngx_dlss.dll'});
 const x86=p.getByRole('row').filter({hasText:'Win32/nvngx_dlss.dll'});
 await expect(x64.getByRole('cell').nth(2).locator('.file-target-value')).toHaveText('3.7.10.0（文件不同，SHA-256 aaaaaaaaaaaa）');
 await expect(x64.locator('.file-version-link')).toBeEnabled();
 await expect(x86.locator('.file-version-link')).toHaveCount(0);
 await expect(x86.getByRole('cell').nth(2)).toHaveText('所选文件位数不匹配');
 await expect(p.getByRole('row').filter({hasText:'libxess_fg.dll'}).getByRole('cell').nth(2)).toHaveText('3.0.0.0（安装记录）');
 const streamline=p.getByRole('row').filter({hasText:'sl.interposer.dll'});await streamline.getByText('路径与来源').click();
 await streamline.getByRole('button',{name:'打开所在文件夹'}).click();
 assert.deepEqual(await p.evaluate(()=>window.qa.audit().openedComponentFolder),{dir,rel:'Engine/Streamline/sl.interposer.dll',scope:'game'});
 await p.getByRole('tab',{name:'画质与补帧'}).click();
 await p.getByRole('radio',{name:/ANR FG B20/}).first().click();await presetButton.click();
 await expect(saved.getByRole('button',{name:'应用',exact:true})).toBeDisabled();
 await expect(saved.getByText('预设路线与当前游戏配置路线不一致')).toBeVisible();
 await dialog.getByRole('button',{name:'关闭',exact:true}).click();
 await nav.getByRole('button',{name:'设置',exact:true}).click();await tab('数据与缓存').click();
 const openReset=selected.getByRole('button',{name:'查看重置选项'});
 await expect(selected.getByRole('button',{name:'清理缓存',exact:true})).toHaveCount(0);
 const reset=p.getByRole('dialog',{name:'清理缓存并恢复初始状态'});
 await openReset.click();const restoreGames=reset.getByRole('checkbox',{name:'同时还原所有已部署游戏'});
 await expect(restoreGames).not.toBeChecked();await restoreGames.check();await expect(reset.getByText('Fixture game')).toBeVisible();
 await reset.getByRole('button',{name:'取消',exact:true}).click();assert.equal(await p.evaluate(()=>window.qa.audit().storageResets),undefined);
 await openReset.click();await expect(restoreGames).not.toBeChecked();await restoreGames.check();
 await reset.getByRole('button',{name:'还原并清理'}).click();await expect(reset.getByText('已还原',{exact:true})).toBeVisible();
 assert.deepEqual(await p.evaluate(()=>window.qa.audit().storageResets),['reviewed-games']);
 await reset.getByRole('button',{name:'关闭',exact:true}).click();
 await openReset.click();await reset.getByRole('button',{name:'清理并重置'}).click();
 await expect(reset.getByRole('status')).toContainText('1 KB');
 assert.deepEqual(await p.evaluate(()=>window.qa.audit().storageResets),['reviewed-games',null]);
 await reset.getByRole('button',{name:'关闭',exact:true}).click();await tab('界面外观').click();await expect(font).toHaveValue('14');
 await verifyInstalledFilter(p);
 await verifyFilteredListKeyboard(p);
 assert.deepEqual(errors,[]);console.log('Alignment UI passed: layout controls, installed frame preset restore, route isolation, background scan refresh and report exports.');
 }finally{await close();}})().catch(error=>{console.error(error);process.exitCode=1;});
