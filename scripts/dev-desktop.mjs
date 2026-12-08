import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import electron from 'electron';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const origin = 'http://127.0.0.1:5173';
const socket = 'ws://127.0.0.1:5173';
const nonce = randomBytes(18).toString('base64');
const dir = new URL('../dist/dev-ui/', import.meta.url);
const ready = Promise.withResolvers();
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const desktopArgs = process.argv.slice(2).filter(arg => arg !== '--restart-debug');
if (process.argv.includes('--restart-debug')) {
  const request = spawn(electron, ['.', '--restart-debug', '--handoff-dev'], {
    cwd: root, env, stdio: 'ignore', windowsHide: true,
  });
  const [code] = await once(request, 'exit');
  if (code !== 0) throw Error('The development window could not be restarted.');
  // The previous supervisor closes Vite after its Electron child exits.
  const until = Date.now() + 10000;
  for (;;) {
    try { await fetch(origin, { method: 'HEAD', signal: AbortSignal.timeout(500) }); }
    catch (error) {
      if (error?.cause?.code === 'ECONNREFUSED' || error?.code === 'ECONNREFUSED') break;
    }
    if (Date.now() >= until) throw Error('The current session still owns the development port. Finish its operation before restarting.');
    await delay(100);
  }
}
const server = await createServer({
  configFile: fileURLToPath(new URL('../vite.config.mjs', import.meta.url)),
  experimental: { bundledDev: true },
  html: { cspNonce: nonce },
  server: { origin, cors: { origin: 'null' }, fs: { allow: [root] } },
  plugins: [{
    name: 'desktop-dev-html',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        // Bundled dev combines the React Refresh preamble and the HTML entry.
        // Defer the app's module graph until the preamble has run. Otherwise
        // shared React chunks execute first as static imports of that bundle.
        return html.replace('<script type="module" src="/src/main.tsx"></script>',
          '<script type="module">import("/src/main.tsx")</script>')
          .replace("script-src 'self'", `script-src 'self' ${origin} 'nonce-${nonce}'`)
          .replace("connect-src 'none'", `connect-src 'self' ${socket}`);
      },
    },
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        try {
          const entries = ['index.html', 'overlay-panel.html'];
          if (!entries.every(name => bundle[name]?.type === 'asset')) return;
          // Keep a file-origin document for local artwork. Its modules, styles
          // and React refresh runtime resolve against this Vite instance.
          await mkdir(dir, { recursive: true });
          for (const name of entries) {
            const html = bundle[name].source.toString().replace('<head>', `<head><base href="${origin}/">`)
              .replace("default-src 'self'", `default-src 'self' ${origin}`)
              .replace("style-src 'self'", `style-src 'self' ${origin}`)
              .replace("img-src 'self'", `img-src 'self' ${origin}`)
              .replace("connect-src 'self'", `connect-src 'self' ${origin}`);
            await writeFile(new URL(name, dir), html);
          }
          ready.resolve();
        } catch (error) {
          ready.reject(error);
          throw error;
        }
      },
    },
    buildEnd(error) {
      if (error) ready.reject(error);
    },
  }],
});

try {
  await server.listen();
  await ready.promise;

  const desktop = spawn(electron, ['.', '--dev-ui', ...desktopArgs], {
    cwd: root, env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  const stop = () => { if (!desktop.killed) desktop.kill(); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    process.exitCode = await new Promise((resolve, reject) => {
      desktop.once('error', reject);
      desktop.once('exit', code => resolve(code ?? 1));
    });
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
} finally {
  await server.close();
}
