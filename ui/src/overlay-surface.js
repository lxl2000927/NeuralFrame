import '../../src/renderer/style.css';
import '../../src/renderer/overlay-lab.css';
import '../../src/renderer/overlay-controls.css';
import '../../src/renderer/overlay-compact.css';
import '../../src/renderer/overlay-surface.css';
import '../../src/renderer/overlay-typography.css';
import '../../src/renderer/overlay-panel.js';
import '../../src/renderer/overlay-live.js';
import * as zh from '../../src/shared/overlay-zh.js';
import { setLanguage, t } from './i18n';
import { keyLabel } from './overlay-hotkey';
import { motionKey, readMotionQuality } from './motionPreferences';

function syncMotion() {
  document.documentElement.dataset.motion = readMotionQuality();
}
syncMotion();
window.addEventListener('storage', event => {
  if (event.key === motionKey || event.key === null) syncMotion();
});

const root = document.getElementById('panel');
// Vite names this entry relative to its server root. Electron's file URL has
// a different pathname, so the client's HTML-specific reload check misses it.
if (import.meta.hot) import.meta.hot.on('vite:beforeFullReload', update => {
  if (update.path === '/overlay-panel.html') window.location.reload();
});
window.overlayZh ??= zh.default || zh;
let language = 'zh';
const cache = new Map();
// The native surface receives frequent telemetry with the same labels.
function translate(text) {
  if (language !== 'en' || !/[\u3400-\u9fff]/.test(text)) return text;
  if (!cache.has(text)) {
    if (cache.size >= 512) cache.clear();
    cache.set(text, t(text));
  }
  return cache.get(text);
}
const redraw = window.mountOverlayLive(root, { translate });
window.overlayRuntime.onPreferences(value => {
  document.documentElement.dataset.safeGraphics = String(value.safeGraphics === true);
  window.applyOverlayTheme(root, value);
  root.dataset.overlayHotkey = keyLabel(value.hotkey);
  const next = value.language === 'en' ? 'en' : 'zh';
  if (next !== language) {
    language = next;
    setLanguage(next, false);
    redraw();
  }
  const footer = root.querySelector('.ol-live-hotkey');
  if (footer) footer.textContent = translate(`${root.dataset.overlayHotkey} 显示／隐藏 · 拖动标题栏移动 · 右下角缩放 · Home 高级菜单`);
});
