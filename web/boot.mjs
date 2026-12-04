/** Loaded before app.js on the static site: answers the app's /api calls inside the page. */
import './buffer.mjs';
import { createBrowserBackend } from './backend.mjs';
import { PROVIDERS } from './agents.mjs';

let storage;
try {
  storage = window.localStorage;
} catch {
  storage = { getItem: () => null, setItem() {}, removeItem() {} };
}
const backend = createBrowserBackend({ storage });
const network = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  if (typeof input !== 'string' || !input.startsWith('/api/')) return network(input, init);
  const { status, body } = await backend.request(input, { method: init.method, body: init.body });
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
};
window.sophiaBrowser = {
  providers: PROVIDERS,
  setAI: choice => backend.setAI(choice),
  aiChoice: () => backend.aiChoice(),
};

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
