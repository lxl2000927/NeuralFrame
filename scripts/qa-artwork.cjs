const { launchFixture } = require('../test/fixtures/launch-electron.cjs');
const assert=require('node:assert/strict');
(async()=>{
  const { app, close } = await launchFixture({ main: 'neuralframe-artwork-main.cjs' });
  try{
    const p=await app.firstWindow();p.setDefaultTimeout(15_000);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].show());
    // Windows can clamp the requested window to the runner's narrow desktop.
    // Start with both panels visible before exercising the compact layout below.
    await p.setViewportSize({width:1280,height:900});
    const errors=[];p.on('pageerror',e=>errors.push(e.message));
    const audit=()=>p.evaluate(()=>window.artworkQA.audit());
    const ready=async locator=>{await locator.waitFor();await locator.evaluate(img=>img.decode());};
    const idle=()=>p.waitForFunction(()=>window.artworkQA.audit().active===0);
    const paint=()=>p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const nav=p.getByRole('navigation');
    const card=name=>p.getByRole('article',{name,exact:true});
    await p.emulateMedia({reducedMotion:'no-preference'});
    await ready(card('Game 000').locator('img'));
    await ready(card('Game 001').locator('img'));
    await p.waitForFunction(()=>window.artworkQA.audit().active===4);
    const first=await audit();assert.equal(first.requests.length,4);assert.equal(first.peak,4);
    assert.ok(first.requests.every(r=>r.kind==='tile'||r.kind==='cover'));
    assert.ok(first.requests.every(r=>!['Game 000','Game 001'].includes(r.name)),'Cached and custom artwork needs no request');
    assert.equal(first.scans,0,'A fully scanned large library must not be scanned again for artwork');
    // Verify tilt on the actual favorite card, including the static fallback.
    if (await p.evaluate(()=>matchMedia('(hover: hover) and (prefers-reduced-transparency: no-preference) and (forced-colors: none)').matches)) {
      const tile = card('Game 000'), face = tile.locator('.card-face');
      const box = await tile.boundingBox();
      for (const side of [-1,1]) {
        await p.mouse.move(box.x + box.width * (.5 + side * .22), box.y + box.height * .3);
        await p.waitForFunction(side => {
          const el = document.querySelector('.home-game-card .card-face');
          return el && Number(el.style.getPropertyValue('--tilt-x')) * side > .05;
        }, side);
      }
      assert.equal(await face.evaluate(el=>el.closest('.home-panel-scroll').scrollWidth-el.closest('.home-panel-scroll').clientWidth),0);
      await p.emulateMedia({reducedMotion:'reduce'});
      assert.equal(await face.evaluate(el=>getComputedStyle(el).transform),'none');
      await p.emulateMedia({reducedMotion:'no-preference'});
    }
    await card('Game 002').click({button:'right'});
    const custom=card('Game 002').locator('.artwork img');await ready(custom);
    assert.match(decodeURIComponent(await custom.getAttribute('src')),/custom-Game 002/);
    await nav.getByRole('button',{name:'游戏',exact:true}).click();
    assert.equal(await p.locator('.game-list .game-row').count(),160);
    const search=p.getByRole('searchbox',{name:'搜索游戏',exact:true});
    await search.fill('Game 159');
    const last=p.locator('.game-list').getByRole('button',{name:/Game 159/});await last.click();
    await p.getByRole('heading',{name:'Game 159',exact:true}).waitFor();
    await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await p.evaluate(()=>window.artworkQA.releaseOne());
    await p.waitForFunction(()=>window.artworkQA.audit().requests.length>4);
    const prioritized=(await audit()).requests[4];
    assert.equal(prioritized.name,'Game 159','Searching a late game bypasses the hidden library queue');
    assert.equal(prioritized.kind,'hero','The selected details illustration has first priority');
    await p.evaluate(()=>window.artworkQA.releaseAll());
    await ready(last.locator('img'));
    assert.match(decodeURIComponent(await last.locator('img').getAttribute('src')),/159-hero/,'A missing portrait can fall back to its horizontal illustration');
    await ready(p.locator('.game-identity img'));
    assert.match(decodeURIComponent(await p.locator('.game-identity img').getAttribute('src')),/159-hero/);
    await search.fill('');
    const tileFallback=p.locator('.game-list').getByRole('button',{name:/Game 004/}).locator('img');
    await ready(tileFallback);
    assert.match(decodeURIComponent(await tileFallback.getAttribute('src')),/4-tile/,'A cached tile remains usable when no portrait is available');
    const repaired=p.locator('.game-list').getByRole('button',{name:/Game 006/}).locator('img');
    await ready(repaired);
    assert.match(decodeURIComponent(await repaired.getAttribute('src')),/6-repaired-cover/,'A broken cached portrait is repaired automatically');
    assert.equal(await p.locator('img[src="data:image/png;base64,broken-six"]').count(),0,'The failed URL is excluded across mounted views');
    const repairCalls=(await audit()).requests.filter(r=>r.name==='Game 006'&&r.kind==='cover');
    assert.equal(repairCalls.length,1);assert.deepEqual(repairCalls[0].options,{retry:true,invalidUrl:'data:image/png;base64,broken-six'});
    const brokenAgain=p.locator('.game-list').getByRole('button',{name:/Game 008/}).locator('img');
    await ready(brokenAgain);await idle();
    assert.match(decodeURIComponent(await brokenAgain.getAttribute('src')),/8-hero/,'An unrepaired URL falls back without looping');
    assert.equal((await audit()).requests.filter(r=>r.name==='Game 008'&&r.kind==='cover').length,1);
    const near=await p.locator('.game-list-scroll').evaluate(root=>{
      const box=root.getBoundingClientRect();
      const row=[...root.querySelectorAll('.game-row')].find(el=>{const r=el.querySelector('.artwork').getBoundingClientRect();return r.top>box.bottom&&r.top<box.bottom+160;});
      return row?.querySelector('strong').textContent;
    });
    assert.ok(near,'There is a game within the next 160 pixels of the nested list');
    await p.waitForFunction(name=>window.artworkQA.audit().requests.some(r=>r.name===name&&r.kind==='cover'),near);
    await p.locator('.game-list-scroll').evaluate(el=>{el.scrollTop=el.scrollHeight;});
    await ready(p.locator('.game-list').getByRole('button',{name:/Game 157/}).locator('img'));
    const afterScroll=await audit();assert.ok(afterScroll.requests.length<45,'Only the visible portion of 160 games requests art');
    const pairs=afterScroll.requests.map(r=>r.dir+'|'+r.kind);assert.equal(new Set(pairs).size,pairs.length,'Duplicate views share one request per resource');
    await search.fill('Game 158');await p.waitForFunction(()=>{
      const q=window.artworkQA.audit();return q.requests.some(r=>r.name==='Game 158'&&r.kind==='hero')&&q.active===0;
    });
    const missingBefore=(await audit()).requests.filter(r=>r.name==='Game 158').length;
    await search.fill('Game 159');await search.fill('Game 158');
    await nav.getByRole('button',{name:'首页',exact:true}).click();await ready(custom);
    await ready(card('Game 003').locator('img'));
    assert.match(decodeURIComponent(await card('Game 003').locator('img').getAttribute('src')),/3-hero/,'A missing home tile can fall back to a horizontal illustration');
    assert.match(decodeURIComponent(await custom.getAttribute('src')),/custom-Game 002/,'Late online art never replaces a custom cover');
    await paint();await p.evaluate(()=>window.dispatchEvent(new Event('online')));await paint();await idle();
    assert.equal((await audit()).requests.filter(r=>r.name==='Game 158').length,missingBefore,'Restoring the network does not request artwork on a hidden page');
    const customOne=card('Game 001').locator('img');
    await customOne.evaluate(img=>img.dispatchEvent(new Event('error')));await paint();
    assert.equal(await card('Game 001').locator('img').count(),0);
    assert.equal((await audit()).requests.filter(r=>r.name==='Game 001').length,0,'A missing custom file is never replaced online');
    await card('Game 001').click({button:'right'});await ready(card('Game 001').locator('img'));
    assert.match(decodeURIComponent(await card('Game 001').locator('img').getAttribute('src')),/custom-Game 001/);
    await p.evaluate(()=>window.artworkQA.recover(158));
    await nav.getByRole('button',{name:'游戏',exact:true}).click();
    assert.equal((await audit()).requests.filter(r=>r.name==='Game 158').length,missingBefore,'Returning to a page does not retry failed images');
    const beforeOnline=await audit();await p.evaluate(()=>window.dispatchEvent(new Event('online')));
    const recoveredImage=p.locator('.game-list').getByRole('button',{name:/Game 158/}).locator('img');await ready(recoveredImage);
    assert.match(decodeURIComponent(await recoveredImage.getAttribute('src')),/158-recovered-cover/);
    const afterOnline=await audit();assert.equal(afterOnline.libraryReads,beforeOnline.libraryReads);assert.equal(afterOnline.scans,beforeOnline.scans);
    assert.ok(afterOnline.requests.some(r=>r.name==='Game 158'&&r.options?.retry),'Network recovery explicitly bypasses the negative cache');
    await search.fill('Game 154');await idle();
    await p.evaluate(()=>window.artworkQA.recover(154));
    const manualBefore=(await audit()).requests.filter(r=>r.name==='Game 154').length;
    await nav.getByRole('button',{name:'首页',exact:true}).click();await p.getByRole('button',{name:'扫描游戏库',exact:true}).click();
    await nav.getByRole('button',{name:'游戏',exact:true}).click();
    const manualImage=p.locator('.game-list').getByRole('button',{name:/Game 154/}).locator('img');await ready(manualImage);
    assert.match(decodeURIComponent(await manualImage.getAttribute('src')),/154-recovered-cover/);
    assert.equal((await audit()).requests.filter(r=>r.name==='Game 154').length,manualBefore+1,'Explicit scanning retries a previous miss once');
    await nav.getByRole('button',{name:'首页',exact:true}).click();await idle();
    const favorites=p.locator('.home-favorites');
    const viewport=await p.evaluate(()=>({width:innerWidth,height:innerHeight}));
    await p.setViewportSize({width:960,height:640});
    await p.getByRole('radio',{name:/收藏/}).click();
    await favorites.evaluate(el=>{
      el.scrollTop+=el.children[100].getBoundingClientRect().top-el.getBoundingClientRect().top;
    });
    await ready(card('Game 100').locator('img'));
    await p.getByRole('radio',{name:/最近配置/}).click();
    await paint();await idle();
    assert.ok(!(await audit()).requests.some(r=>r.name==='Game 128'&&r.kind==='tile'),'Hidden favorites do not fetch distant covers');
    await p.setViewportSize(viewport);
    await card('Game 100').scrollIntoViewIfNeeded();
    await ready(card('Game 100').locator('img'));await idle();
    // Exercise the first and last rows, including a return to the current selection.
    await p.setViewportSize({width:960,height:640});
    await nav.getByRole('button',{name:'游戏',exact:true}).click();
    const rows=p.locator('.game-list .game-row');
    await search.fill('');
    await paint();
    assert.equal(await rows.count(),160);
    await rows.first().focus();
    for (const [key,index] of [['End',159],['ArrowUp',158],['Home',0],['ArrowDown',1],['ArrowUp',0]]) {
      await p.keyboard.press(key);
      await paint();
      const current=await rows.nth(index).evaluate(el=>{
        const box=el.getBoundingClientRect(), root=el.closest('.game-list-scroll');
        const search=root.querySelector('.game-search-bar').getBoundingClientRect();
        return {selected:el.getAttribute('aria-pressed'), focus:el===document.activeElement,
          visible:box.top>=search.bottom-1 && box.bottom<=root.getBoundingClientRect().bottom+1};
      });
      assert.deepEqual(current,{selected:'true',focus:true,visible:true},'Keyboard selection '+key);
    }
    await rows.nth(1).focus();
    await p.keyboard.press('ArrowUp');
    assert.ok(await rows.first().evaluate(el=>el===document.activeElement && el.matches('.selected')));
    assert.equal((await audit()).peak,4);assert.deepEqual(errors,[]);
    console.log('Large-library artwork workflow passed: 160 games, visible priority, nested preloading, broken image repair, explicit retry, online recovery, custom protection and no automatic retry loop.');
    console.log(JSON.stringify(await audit(),null,2));
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
