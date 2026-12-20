'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const {unpack} = require('../src/core/component-archive');
const { execFileSync } = require('child_process');
const feederRelease = require('../src/core/feeder-release');
const renodx = require('../src/core/renodx-release');

const ROOT = path.resolve(__dirname, '..');
const PREVIOUS = path.join(ROOT, 'payload');
const {packs} = require('../src/core/runtime-catalog.json');
const pack = id => packs.find(item => item.id === id);
const inputs = id => pack(id).files.filter(entry => !entry.path.startsWith('licenses/'));
const enhancedIds = ['mfg-renodx', 'mfg-universal', 'mfg-optiscaler-170', 'mfg-license', 'sr-modern', 'fg-modern', 'sl-modern', 'feeder'];
const CACHE = path.join(ROOT, 'vendor', 'component-cache');

// Pinned downloads keep release builds reproducible and are SHA-256 checked
// before a single file is copied into the application payload.
const COMPONENTS = {
  feeder: feederRelease.archive,
  feederLicense: ['DLSS5-Feeder-LICENSE.txt', 'https://raw.githubusercontent.com/jlrouzies-fr/DLSS5-Feeder/v0.7.0/LICENSE', '6562d5a5e3d7534711e34f4b34335f23f067acc839ae5274c1250bf5f4654b8b'],
  vort: ['vort_Shaders-b410b9f.zip', 'https://codeload.github.com/vortigern11/vort_Shaders/zip/b410b9f0c0fbb83c8cb42164aaf1655fab386f4a', '231ba34a75556f9943e359559a89b0d0cc2caa322d9dcdee5630061bf9fe13b6'],
  reshadeHeader: ['ReShade.fxh', 'https://raw.githubusercontent.com/crosire/reshade-shaders/ee30868391d4ad103db60489820102d8fd40e3c1/Shaders/ReShade.fxh', '6dabfbbaf968c3871905d2ea17f96572ff7b1cec01310b5d0e5252b66b30174f'],
  reshadeUiHeader: ['ReShadeUI.fxh', 'https://raw.githubusercontent.com/crosire/reshade-shaders/ee30868391d4ad103db60489820102d8fd40e3c1/Shaders/ReShadeUI.fxh', '78adf672df47460297eb9fe6dd238d2aafa24510b52b84feb1a745dff70eb901']
};

// Collect from the supplied source or the checkout's payload source folder.
const DEFAULT_SOURCES = [
  process.argv[2],
  path.join(ROOT, 'vendor', 'payload-source')
].filter(Boolean);

// vendor/ comes first: a copy that lives with the project cannot be cleaned
// out of Downloads between builds, which is how one release shipped without it.
const RESHADE_DIRS = [
  path.join(ROOT, 'vendor'),
  path.join(os.homedir(), 'Downloads'),
  path.join(os.homedir(), 'OneDrive', 'Downloads'),
  path.join(os.homedir(), 'Desktop')
];

function copyFile(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  const mb = (fs.statSync(dest).size / 1048576).toFixed(1);
  console.log(`  + ${path.relative(ROOT, dest)}  (${mb} MB)`);
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

async function pinned(component) {
  const [name, url, expected] = component;
  fs.mkdirSync(CACHE, { recursive: true });
  const dest = path.join(CACHE, name);
  if (fs.existsSync(dest) && sha256(dest) === expected) return dest;
  console.log(`  downloading ${name}`);
  const response = await fetch(url, { headers: { 'User-Agent': 'NeuralFrame-build' } });
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`);
  fs.writeFileSync(dest, Buffer.from(await response.arrayBuffer()));
  const actual = sha256(dest);
  if (actual !== expected) {
    fs.unlinkSync(dest);
    throw new Error(`SHA-256 mismatch for ${name}: ${actual}`);
  }
  return dest;
}

let work;
async function extracted(component, folder) {
  const zip = await pinned(component);
  // 仅复用本轮从已校验压缩包生成的解压目录。
  const dest = path.join(work, folder);
  if (!fs.existsSync(dest)) {
    fs.mkdirSync(dest);
    await unpack(zip, dest);
  }
  return dest;
}

function findSource() {
  for (const dir of DEFAULT_SOURCES) {
    const streamline = fs.existsSync(path.join(dir, 'streamline'))
      ? path.join(dir, 'streamline')
      : dir;
    try {
      const files = fs.readdirSync(streamline);
      if (files.some((f) => /^nvngx_dlssnr\.dll$/i.test(f))) return { dir, streamline };
    } catch {}
  }
  return null;
}

function matches(file, entry) {
  const stat = fs.statSync(file, {throwIfNoEntry:false});
  return stat?.isFile() && stat.size === entry.size && sha256(file) === entry.sha256;
}

function verified(entry, candidates) {
  const file = candidates.find(candidate => matches(candidate, entry));
  if (!file) throw Error(`缺失或指纹不符：${entry.path} (SHA-256 ${entry.sha256})，检查：${candidates.join(', ')}`);
  return file;
}

// 只接受目录指定的 Addon 安装器；同名文件也必须验证，不能按版本排序猜测。
function findReShadeSetup(dirs) {
  const entry = inputs('reshade').find(item => item.path === `ReShade_Setup_${pack('reshade').version}_Addon.exe`);
  return verified(entry, dirs.map(dir => path.join(dir, entry.path)));
}

async function collectEnhanced(source, target, work) {
  const cache = path.join(ROOT, 'vendor/enhanced-cache');
  for (const id of enhancedIds) {
    const release = pack(id);
    for (const entry of inputs(id).filter(item => item.path.startsWith('enhanced/'))) {
      const name = path.basename(entry.path);
      let rel = name;
      if (entry.archivePath) rel = path.join(path.basename(release.archive, '.zip'), entry.archivePath);
      else if (name === 'renodx-mfgunlock.addon64') rel = `renodx-mfgunlock-${release.version}.addon64`;
      else if (id === 'feeder') rel = entry.path.replace('enhanced/feeder-', 'DLSS5-Feeder-');
      else if (id === 'sl-modern') rel = `streamline_${release.version}.0/${name}`;
      else if (id === 'sr-modern' || id === 'fg-modern') rel = `${path.basename(name,'.dll')}_${release.version}/${name}`;
      const candidates = [path.join(source,entry.path),path.join(cache,rel),path.join(PREVIOUS,entry.path)];
      if (id === 'mfg-license') candidates.unshift(path.join(ROOT,'assets/licenses',name));
      // 两个同名 DLL 的原版压缩包不可混用，也不信任旧解压缓存。
      if (entry.archivePath && !candidates.some(file => matches(file,entry))) {
        const archives = [cache,CACHE,source].map(dir => path.join(dir,release.archive));
        const zip = archives.find(file => matches(file,release));
        if (zip) {
          const dir = fs.mkdtempSync(path.join(work,id+'-'));
          await unpack(zip,dir);
          candidates.push(path.join(dir,entry.archivePath));
        }
      }
      copyFile(verified(entry,candidates),path.join(target,entry.path));
    }
  }
}

// The two RenoDX consumers this app can install, each pinned by release URL
// and digest in src/core/renodx-release.js. A copy in the selected source
// directory is still accepted - a build machine without a network keeps working -
// but it has to be the pinned file, because the digest is the only thing
// standing between the build and a file that merely has the right name.
const RENODX = { 'renodx-dlss5.addon64': renodx.CONSUMER, 'renodx-dlss.addon64': renodx.MULTIPASS };

async function findRenoDxAddon(sourceDir, wanted) {
  const release = RENODX[wanted];
  for (const dir of new Set([sourceDir, ...DEFAULT_SOURCES, path.join(sourceDir,'feeder/host64'), path.join(PREVIOUS,'feeder/host64')])) {
    let files = [];
    try { files = fs.readdirSync(dir); } catch { continue; }
    const name = files.find((file) => file.toLowerCase() === wanted);
    if (!name) continue;
    const full = path.join(dir, name);
    if (sha256(full) === release.sha256) return full;
  }
  // Nothing local matches the pin, so fetch the release it names.
  try {
    const upstream = await extracted(release.archive, release.archive[0].replace(/.zip$/i, ''));
    const full = path.join(upstream, wanted);
    if (sha256(full) === release.sha256) return full;
    throw new Error(`the release archive does not carry the pinned ${wanted}`);
  } catch (error) {
    console.log(`  note: ${wanted} ${release.version} could not be fetched - ${error.message}`);
    return null;
  }
}
const findHostAddon = (sourceDir) => findRenoDxAddon(sourceDir, 'renodx-dlss5.addon64');

// The overlay will not drive Feeder's sliders unless the binary it finds is the
// exact size and digest compiled into overlay/feeder-controls.hpp. That pin was
// left behind by an earlier upgrade and every slider went quietly unavailable -
// nothing failed, nothing was logged, the panel simply did nothing. The build
// refuses to produce that state again.
function assertOverlayPinMatches() {
  const header = path.join(ROOT, 'overlay', 'feeder-controls.hpp');
  let text = '';
  try { text = fs.readFileSync(header, 'utf8'); } catch { return; }
  const bytes = (text.match(/const unsigned char hash\[\]=\{([^}]+)\}/) || [])[1];
  const size = (text.match(/hash_matches\(module,\s*(\d+)/) || [])[1];
  const pinned = bytes ? bytes.split(',').map((b) => b.trim().replace(/^0x/, '')).join('') : '';
  const wanted = feederRelease.hashes['dlss5-feed.addon64'];
  if (pinned === wanted && Number(size) === feederRelease.addon64Size) return;
  throw new Error([
    'overlay/feeder-controls.hpp is pinned to a different Feeder than the one being shipped.',
    `  shipping  ${feederRelease.version}  ${feederRelease.addon64Size} bytes  ${wanted}`,
    `  overlay   ${size} bytes  ${pinned}`,
    '  Update the hash and size in that header, then run npm run overlay:build.'
  ].join('\n'));
}

// The F8 panel does not talk to the RenoDX add-on by name: it recognises the
// exact build, because it borrows that build's own UI dispatch at addresses
// that move with every release. Shipping a consumer the overlay does not know
// leaves every neural control in the panel dark, with nothing in any log - which
// is exactly what shipping 6.5.3 against a 4.70-only overlay did. The build
// refuses to produce that state again.
function assertOverlayKnowsConsumer() {
  const header = path.join(ROOT, 'overlay', 'renodx-ui-probe.hpp');
  let text = '';
  try { text = fs.readFileSync(header, 'utf8'); } catch { return; }
  const wanted = renodx.CONSUMER.sha256;
  const pinned = [...text.matchAll(/inline const unsigned char sha_\w+\[\] = \{([^}]+)\}/g)]
    .map((match) => match[1].split(',').map((b) => b.trim().replace(/^0x/, '').padStart(2, '0')).join(''));
  if (pinned.includes(wanted)) return;
  throw new Error([
    'overlay/renodx-ui-probe.hpp does not know the RenoDX consumer being shipped,',
    'so the F8 panel would show no neural controls at all.',
    `  shipping  ${renodx.CONSUMER.version}  ${wanted}`,
    `  overlay   ${pinned.join('\n            ') || '(none)'}`,
    '  Add the build to known_builds with its own offsets, then run npm run overlay:build.'
  ].join('\n'));
}

async function collectFeeder(source, PAYLOAD) {
  assertOverlayPinMatches();
  assertOverlayKnowsConsumer();
  console.log(`\nDLSS5-Feeder v${feederRelease.version} (matching 32/64-bit clients and host):`);
  const feeder = path.join(PAYLOAD, 'feeder');
  const upstream = await extracted(COMPONENTS.feeder, `feeder-${feederRelease.version}`);
  for (const [rel, expected] of Object.entries(feederRelease.hashes)) {
    const src = path.join(upstream, rel === 'dlss5-feed-host64.exe' ? 'host64/dlss5-feed-host64.exe' : rel);
    if (sha256(src) !== expected) throw new Error(`Feeder release mismatch: ${rel}`);
    copyFile(src, path.join(feeder, rel));
  }
  copyFile(path.join(upstream, 'Verify-DLSS5Feeder.ps1'), path.join(feeder, 'Verify-DLSS5Feeder.ps1'));
  copyFile(await pinned(COMPONENTS.reshadeHeader), path.join(feeder, 'reshade-shaders', 'Shaders', COMPONENTS.reshadeHeader[0]));
  copyFile(await pinned(COMPONENTS.reshadeUiHeader), path.join(feeder, 'reshade-shaders', 'Shaders', COMPONENTS.reshadeUiHeader[0]));
  copyFile(await pinned(COMPONENTS.feederLicense), path.join(feeder, 'licenses', COMPONENTS.feederLicense[0]));

  const vortRoot = await extracted(COMPONENTS.vort, 'vort-b410b9f');
  const vortPackage = fs.readdirSync(vortRoot).map((name) => path.join(vortRoot, name))
    .find((dir) => fs.statSync(dir).isDirectory());
  copyFile(path.join(vortPackage, 'Shaders', 'vort_Motion.fx'), path.join(feeder, 'reshade-shaders', 'Shaders', 'vort_Motion.fx'));
  for (const entry of inputs('feeder')) {
    if (!/^feeder\/reshade-shaders\/(Shaders\/Includes|Textures)\//.test(entry.path)) continue;
    copyFile(path.join(vortPackage,entry.path.slice('feeder/reshade-shaders/'.length)),path.join(PAYLOAD,entry.path));
  }
  copyFile(path.join(vortPackage, 'LICENSE'), path.join(feeder, 'licenses', 'VORT-LICENSE.txt'));

  // dgVoodoo forbids bundling in general-purpose launchers/frameworks.
  // The app downloads the full official archive on first DX8/DX9 install.

  const hostAddon = await findHostAddon(source.dir);
  if (!hostAddon) {
    throw new Error(`The verified RenoDX DLSS5 ${renodx.CONSUMER.version} add-on required by Feeder was not found.`);
  }
  copyFile(hostAddon, path.join(feeder, 'host64', 'renodx-dlss5.addon64'));
  const multipass = await findRenoDxAddon(source.dir, 'renodx-dlss.addon64');
  if (!multipass) throw Error('缺少运行包必需的 renodx-dlss.addon64');
  copyFile(multipass, path.join(feeder, 'host64', 'renodx-dlss.addon64'));
  const drawText = 'reshade-shaders/Shaders/DrawText.fxh';
  copyFile(path.join(PAYLOAD, 'enhanced/feeder-1.19.0', drawText), path.join(feeder, drawText));
  fs.mkdirSync(path.join(feeder, 'licenses'), { recursive: true });
  fs.writeFileSync(path.join(feeder, 'licenses', 'THIRD-PARTY-SOURCES.txt'), [
    `DLSS5-Feeder v${feederRelease.version} — https://github.com/jlrouzies-fr/DLSS5-Feeder`,
    'VORT shaders b410b9f0c0fbb83c8cb42164aaf1655fab386f4a — https://github.com/vortigern11/vort_Shaders',
    'ReShade headers ee30868391d4ad103db60489820102d8fd40e3c1 — https://github.com/crosire/reshade-shaders',
    `dgVoodoo2 v${require('../src/core/runtime-components').DGVOODOO_VERSION} — downloaded at runtime; not bundled — https://github.com/dege-diosg/dgVoodoo2`,
    `RenoDX DLSS5 add-on v${renodx.CONSUMER.version} — https://github.com/clshortfuse/renodx`,
    `RenoDX DLSS Tool add-on ${renodx.MULTIPASS.version} — https://github.com/clshortfuse/renodx`,
    ''
  ].join('\r\n'));
}

async function collect(PAYLOAD) {
const source = findSource();
if (!source) throw Error('缺少 nvngx_dlssnr.dll，请指定源目录：npm run payload -- "C:\\path\\to\\payload-source"');
await collectEnhanced(source.dir, PAYLOAD, work);
const reshade = findReShadeSetup([source.dir, ...RESHADE_DIRS, PREVIOUS]);

// The native add-ons and the 32-bit preloader are built locally. Recover
// their pinned bytes before replacing the previous development payload.
for (const entry of inputs('localization')) {
  const file = [path.join(ROOT, 'dist/runtime-bootstrap'), PREVIOUS, source.dir]
    .map(dir => path.join(dir,entry.path)).find(file => matches(file,entry));
  if (!file) throw Error('Missing verified native bootstrap file: ' + entry.path + '. See the native bootstrap instructions in docs/development.md.');
  copyFile(file,path.join(PAYLOAD,entry.path));
}
console.log(`Source: ${source.streamline}`);
for (const entry of ['nr-3108','sr-baseline','fg-baseline','rr-baseline','sl-baseline'].flatMap(inputs)) {
  const files = [source.dir,source.streamline].map(dir => path.join(dir,path.basename(entry.path)));
  copyFile(verified(entry,files),path.join(PAYLOAD,entry.path));
}

// The native route's consumer is the verified renodx-dlss5 build, by name. It
// used to be "the first .addon64 beside the source", and once the multipass
// consumer was placed there too it sorted first: 2.2.5 shipped it as the native
// route's add-on, and every native install became a multipass one.
const addon = await findHostAddon(source.dir);
if (!addon) throw Error('缺少通过校验的 renodx-dlss5.addon64');
copyFile(addon, path.join(PAYLOAD, 'renodx-dlss5.addon64'));

// Preserve support for bundled optional builds, but never bring back the old
// DX12/DX11/DX9 companion that duplicates the integrated routes.
const EXTRAS = path.join(work, 'addons');
fs.mkdirSync(EXTRAS, { recursive: true });
const deprecated = new Set(['76e8a0c90a6b99a7']);
let extras = 0;
for (const dir of DEFAULT_SOURCES) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const sub = path.join(dir, e.name);
    let files = [];
    try { files = fs.readdirSync(sub).filter((f) => /\.addon(64)?$/i.test(f)); } catch { continue; }
    for (const f of files) {
      const from = path.join(sub, f);
      const bytes = fs.readFileSync(from);
      const id = crypto.createHash('sha1').update(bytes).digest('hex').slice(0, 16);
      if (deprecated.has(id)) continue;
      if (bytes.equals(fs.readFileSync(addon))) continue;
      const dest = path.join(EXTRAS, f);
      if (fs.existsSync(dest)) continue;
      copyFile(from, dest);
      extras++;
    }
  }
  if (extras) break;
}

console.log(`  (${extras} optional add-on build${extras === 1 ? '' : 's'} bundled)`);

// The in-game overlay's native add-on, built by scripts/build-overlay.ps1.
// Staged like the payload so electron-builder ships it as resources/overlay.
const OVERLAY_BIN = path.join(work, 'overlay-bin');
const overlayBuild = path.join(ROOT, 'dist', 'overlay', 'dlss5-lab-overlay.addon64');
if (fs.existsSync(overlayBuild)) copyFile(overlayBuild, path.join(OVERLAY_BIN, 'dlss5-lab-overlay.addon64'));
else console.warn('  ! overlay add-on not built - the Overlay page will offer no built-in entry');

const setup = path.join(PAYLOAD,path.basename(reshade));
copyFile(reshade,setup);
// 从本轮安装器提取 Vulkan 层，避免同版本目录残留其他构建的文件。
const reshadeExtract = fs.mkdtempSync(path.join(work,'reshade-'));
execFileSync('tar', ['-xf', setup, '-C', reshadeExtract], { stdio: 'inherit' });
for (const entry of inputs('reshade').filter(item => item.path.startsWith('reshade-vulkan/'))) {
  copyFile(path.join(reshadeExtract,path.basename(entry.path)),path.join(PAYLOAD,entry.path));
}

await collectFeeder(source,PAYLOAD);

// Encore stays an optional original release. Stage a locally cached author
// archive for development without putting it in the distributable bootstrap.
const encorePack = require('../src/core/runtime-catalog.json').packs.find(pack=>pack.id==='encore');
if (fs.existsSync(path.join(CACHE,encorePack.archive))) {
  const folder = await extracted([encorePack.archive,encorePack.url,encorePack.sha256],'RTX-Encore-'+encorePack.version);
  for (const entry of encorePack.files) {
    const file = path.join(folder,entry.archivePath);
    if (fs.statSync(file).size !== entry.size || sha256(file) !== entry.sha256)
      throw new Error('Encore release file does not match the runtime catalog: '+entry.archivePath);
  }
  for (const entry of encorePack.files) copyFile(path.join(folder,entry.archivePath),path.join(PAYLOAD,entry.path));
}

// 发布前复核实际写入的字节；来源说明由本次收集生成。
for (const entry of [...enhancedIds,'localization','reshade','renodx-nr','renodx-multipass',
  'nr-3108','sr-baseline','fg-baseline','rr-baseline','sl-baseline'].flatMap(inputs)) {
  if (entry.path !== 'feeder/licenses/THIRD-PARTY-SOURCES.txt') verified(entry,[path.join(PAYLOAD,entry.path)]);
}
}

async function main() {
  fs.mkdirSync(CACHE,{recursive:true});
  work = fs.mkdtempSync(path.join(CACHE,'payload-stage-'));
  try {
    const staged = path.join(work,'payload');
    await collect(staged);
    // 先在同卷暂存，保留原目录中的额外资源；替换失败时恢复原目录。
    for (const name of ['addons','overlay-bin','payload']) {
      const from = path.join(work,name), to = path.join(ROOT,name);
      if (!fs.existsSync(from)) continue;
      const backup = fs.existsSync(to) && fs.mkdtempSync(path.join(CACHE,`${name}-previous-`));
      const old = backup && path.join(backup,name);
      if (old) fs.renameSync(to,old);
      try { fs.renameSync(from,to); }
      catch (err) {
        if (old) fs.renameSync(old,to);
        throw err;
      }
      if (old) console.log(`原目录已保留：${old}`);
    }
    console.log(`\nPayload ready: ${PREVIOUS}`);
  } finally {
    fs.rmSync(work,{recursive:true,force:true});
  }
}

if (require.main === module) main().catch((err) => {
  console.error(`\nPayload failed: ${err.message}`);
  process.exit(1);
});
