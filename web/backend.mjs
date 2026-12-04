/** Sophia without a server: the same application and kitchen engine the server runs, inside the page,
 * with the household saved in this browser's storage. */
import { createApplication } from '../src/app.mjs';
import { MemoryStore } from '../src/store.mjs';
import { aiSettings, createOwnAgent } from './agents.mjs';

const STATE_KEY = 'sophia-kitchen';
const ID_KEY = 'sophia-household';
const AI_KEY = 'sophia-own-ai';

/** MemoryStore mirrored to localStorage. Re-reads before every operation so two tabs conflict instead of overwriting. */
class BrowserStore extends MemoryStore {
  constructor(storage) {
    super();
    this.storage = storage;
  }
  load() {
    try {
      const raw = JSON.parse(this.storage.getItem(STATE_KEY) || '{}');
      this.records = new Map(Object.entries(raw.records || {}));
      this.quotas = new Map(Object.entries(raw.quotas || {}));
    } catch {
      /* Unreadable or blocked storage: keep what this page has in memory. */
    }
  }
  persist() {
    try {
      this.storage.setItem(
        STATE_KEY,
        JSON.stringify({ records: Object.fromEntries(this.records), quotas: Object.fromEntries(this.quotas) }),
      );
    } catch {
      /* Private windows or full storage: the kitchen then lasts until the page closes. */
    }
  }
  async get(id) {
    this.load();
    return super.get(id);
  }
  async save(id, state, expectedRevision = null) {
    this.load();
    await super.save(id, state, expectedRevision);
    this.persist();
  }
  async consumeQuota(key, limit) {
    this.load();
    const allowed = await super.consumeQuota(key, limit);
    this.persist();
    return allowed;
  }
}

export function createBrowserBackend({ storage, aiFetch } = {}) {
  const read = key => {
    try {
      return storage.getItem(key) || '';
    } catch {
      return '';
    }
  };
  const write = (key, value) => {
    try {
      if (value) storage.setItem(key, value);
      else storage.removeItem(key);
    } catch {
      /* The value lasts for this page only. */
    }
  };
  let id = read(ID_KEY);
  if (!/^[a-f0-9-]{36}$/.test(id)) {
    id = globalThis.crypto.randomUUID();
    write(ID_KEY, id);
  }
  const store = new BrowserStore(storage);
  let settings = null;
  try {
    settings = aiSettings(JSON.parse(read(AI_KEY) || 'null') || {});
  } catch {
    /* Nothing saved yet, or no longer valid: Sophia uses its built-in commands. */
  }
  let app;
  const build = () => {
    app = createApplication({
      store,
      env: { SOPHIA_PROVIDER: 'demo' },
      ...(settings ? { ownAgent: createOwnAgent(settings, { fetch: aiFetch }) } : {}),
    });
  };
  build();
  return {
    /** Same request and response shapes as the server's /api routes. */
    async request(path, { method = 'GET', body } = {}) {
      const response = await app.handle({
        method,
        path,
        headers: { host: 'browser', cookie: `sophia_session=${id}` },
        body,
      });
      const result = JSON.parse(response.body || '{}');
      // Tells the page that there is no server, so it can offer "use your own AI".
      if (result.provider) result.provider = { ...result.provider, browser: true };
      return { status: response.status, body: result };
    },
    /** The visitor's provider, key and model, or null to remove them. They stay in this browser and the key
     * is sent only to that provider. Throws a readable message when something is missing. */
    setAI(choice) {
      settings = choice ? aiSettings(choice) : null;
      write(AI_KEY, settings ? JSON.stringify(settings) : '');
      build();
    },
    /** The saved choice without the key, to prefill the settings form. */
    aiChoice: () =>
      settings ? { provider: settings.provider, model: settings.model, baseUrl: settings.baseUrl || '' } : null,
  };
}
