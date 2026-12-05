// "Copy as cURL" for any request: the open tab, a saved request in the sidebar, or a history entry.
import { findPath } from '@shared/model.js';
import { generate } from '@shared/codegen.js';
import { useStore } from './store.js';
import { varsFor } from './components/VarInput.jsx';
import { prepareForCodegen } from './components/CodePanel.jsx';

/** request: request model; collectionId: where it lives (for collection variables and inherited auth). */
export function requestAsCode(request, collectionId, lang = 'curl', { resolveVars = true } = {}) {
  const st = useStore.getState();
  const col = collectionId && st.collections.find((c) => c.id === collectionId);
  const path = col ? findPath(col, request.id) : null;
  const chain = path ? path.slice(0, -1) : col ? [col] : [];
  const vars = varsFor(st, collectionId);
  const { req, notes } = prepareForCodegen(request, resolveVars ? vars.resolve : (x) => String(x ?? ''), chain);
  return { code: generate(lang, req), notes };
}

export async function copyAsCurl(request, collectionId) {
  const st = useStore.getState();
  try {
    const { code, notes } = requestAsCode(request, collectionId, 'curl');
    await navigator.clipboard.writeText(code);
    st.toast(notes.length ? 'Copied as cURL (' + notes[0] + ')' : 'Copied as cURL', 'success');
  } catch (e) {
    st.toast('Could not copy: ' + e.message, 'error');
  }
}
