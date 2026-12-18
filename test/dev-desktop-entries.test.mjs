import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createServer} from 'vite';
import desktopConfig from '../vite.config.mjs';

test('desktop reload and first overlay visit serve edited modules without a fallback document', async t => {
  // Windows TEMP can contain an 8.3 alias. Vite and Rolldown need the
  // same canonical path for the project root, inputs and watched modules.
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'nf-dev-entries-'));
  let server;
  t.after(async () => {
    try { await server?.close(); } finally { await rm(root, {recursive:true, force:true, maxRetries:5}); }
  });
  const write = (name, contents) => writeFile(path.join(root,name),contents);
  await Promise.all(['main','overlayPreview'].map(async name => {
    const html = name === 'main' ? 'index.html' : 'overlay-preview.html';
    await write(html,`<html><body><script type="module" src="/${name}.js"></script></body></html>`);
    await write(name+'.js',`document.title = "initial-${name}";`);
  }));
  server = await createServer({
    configFile:false, root, logLevel:'silent', experimental:{bundledDev:true},
    plugins:desktopConfig.plugins.filter(plugin => plugin.name === 'electron-dev-entry-refresh'),
    server:{host:'127.0.0.1',port:0,strictPort:true},
    build:{rollupOptions:{input:{main:path.join(root,'index.html'),overlayPreview:path.join(root,'overlay-preview.html')}}},
  });
  await server.listen();
  const origin = 'http://127.0.0.1:'+server.httpServer.address().port;
  const read = async name => (await fetch(origin+'/'+name)).text();
  async function waitForModule(name, marker, openPreview=false) {
    const deadline = Date.now()+10000;
    do {
      if (openPreview) assert.doesNotMatch(await read('overlay-preview.html'), /Bundling in progress/);
      if ((await read('assets/'+name+'.js')).includes(marker)) return;
      await delay(50);
    } while (Date.now()<deadline);
    assert.fail('Module did not refresh: '+name+' (expected '+marker+')');
  }
  await waitForModule('main','initial-main');
  await waitForModule('overlayPreview','initial-overlayPreview');
  await write('main.js','document.title = "updated-main";');
  // The file-origin main document requests this asset directly, without a Vite HTML request.
  await waitForModule('main','updated-main');
  await write('overlayPreview.js','document.title = "updated-overlay";');
  await waitForModule('overlayPreview','updated-overlay',true);
});
