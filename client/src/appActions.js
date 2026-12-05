// App-level actions shared by the app menu (components/AppMenu.jsx) and keyboard shortcuts.
import { useStore, LS, isDirty } from './store.js';
import { api } from './api.js';
import { NAME } from './brand.js';

// Zoom of the whole UI (View > Zoom). Kept per computer; the desktop window has no browser zoom controls.
const STEPS = [0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
export const ZOOM = {
  get: () => Number(LS.get('uiZoom', 1)) || 1,
  apply() {
    const z = ZOOM.get();
    document.documentElement.style.zoom = z === 1 ? '' : String(z);
  },
  set(z) {
    LS.set('uiZoom', z);
    ZOOM.apply();
    window.dispatchEvent(new Event('portside:zoom'));
  },
  step(d) {
    const z = ZOOM.get();
    const i = STEPS.findIndex((x) => x >= z - 0.001);
    const at = i < 0 ? STEPS.length - 1 : i;
    ZOOM.set(STEPS[Math.max(0, Math.min(STEPS.length - 1, at + d))]);
  },
};

let info = null;
export const appInfo = () => (info ??= api.appInfo().catch((e) => ((info = null), Promise.reject(e))));

/** File > Quit (desktop app only). Unsaved tabs are kept as drafts, so quitting never loses them. */
export async function quitApp() {
  const s = useStore.getState();
  const i = await appInfo().catch(() => null);
  if (!i?.canQuit) return false;
  const go = async () => {
    s.flushTabs?.();
    LS.flush?.();
    try {
      await api.appQuit();
    } catch (e) {
      return s.toast(e.message, 'error');
    }
    setTimeout(() => window.close(), 300); // the desktop app closes its window itself; this covers a reused one
  };
  const unsaved = s.tabs.filter(isDirty).length;
  if (!unsaved) return go();
  s.openModal({ type: 'confirm', title: `Quit ${NAME}`, message: `${unsaved} tab(s) have unsaved changes. They are kept as drafts and come back when you start ${NAME} again.`, confirmLabel: 'Quit', onConfirm: go });
}

export async function revealFolder(what) {
  try {
    await api.appReveal(what);
  } catch (e) {
    useStore.getState().toast(e.message, 'error');
  }
}
