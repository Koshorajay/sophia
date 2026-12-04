import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserBackend } from '../web/backend.mjs';

function memoryStorage() {
  const items = new Map();
  return {
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: key => items.delete(key),
  };
}
const chat = (backend, message, extra = {}) =>
  backend.request('/api/chat', { method: 'POST', body: JSON.stringify({ message, ...extra }) });

test('static site: the kitchen runs without a server and survives a reload', async () => {
  const storage = memoryStorage();
  const first = createBrowserBackend({ storage });
  const start = await first.request('/api/state');
  assert.equal(start.status, 200);
  assert.equal(start.body.provider.browser, true);
  assert.equal((await chat(first, 'Dal for the three of us')).body.state.session.dishId, 'dal-tadka');

  const reloaded = createBrowserBackend({ storage });
  const state = (await reloaded.request('/api/state')).body.state;
  assert.equal(state.session.dishId, 'dal-tadka');
});

const settingsFor = provider => ({
  provider,
  key: 'test-only-key',
  model: 'test-model',
  ...(provider === 'custom' ? { baseUrl: 'http://localhost:11434/v1/' } : {}),
});
// Each provider's wire format: first a request to plan dal, then a closing reply.
const toolTurn = {
  gemini: {
    candidates: [
      { content: { role: 'model', parts: [{ functionCall: { name: 'plan_meal', args: { dishId: 'dal-tadka' } } }] } },
    ],
  },
  anthropic: {
    stop_reason: 'tool_use',
    content: [{ type: 'tool_use', id: 't1', name: 'plan_meal', input: { dishId: 'dal-tadka' } }],
  },
  openai: {
    choices: [
      {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: 't1', type: 'function', function: { name: 'plan_meal', arguments: '{"dishId":"dal-tadka"}' } },
          ],
        },
      },
    ],
  },
};
const textTurn = {
  gemini: { candidates: [{ content: { parts: [{ text: 'Dal is planned.' }] } }] },
  anthropic: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Dal is planned.' }] },
  openai: { choices: [{ message: { role: 'assistant', content: 'Dal is planned.' } }] },
};

test('own AI: every provider plans through the kitchen tools with its own address and key header', async () => {
  for (const [provider, format, url, header] of [
    [
      'gemini',
      'gemini',
      'https://generativelanguage.googleapis.com/v1beta/models/test-model:generateContent',
      'x-goog-api-key',
    ],
    ['openai', 'openai', 'https://api.openai.com/v1/chat/completions', 'authorization'],
    ['anthropic', 'anthropic', 'https://api.anthropic.com/v1/messages', 'x-api-key'],
    ['openrouter', 'openai', 'https://openrouter.ai/api/v1/chat/completions', 'authorization'],
    ['groq', 'openai', 'https://api.groq.com/openai/v1/chat/completions', 'authorization'],
    ['mistral', 'openai', 'https://api.mistral.ai/v1/chat/completions', 'authorization'],
    ['custom', 'openai', 'http://localhost:11434/v1/chat/completions', 'authorization'],
  ]) {
    const sent = [];
    const backend = createBrowserBackend({
      storage: memoryStorage(),
      aiFetch: async (address, init) => {
        sent.push({ address, init });
        return new Response(JSON.stringify(sent.length === 1 ? toolTurn[format] : textTurn[format]));
      },
    });
    await backend.request('/api/state');
    backend.setAI(settingsFor(provider));
    const answer = (await chat(backend, 'something warm with lentils please', { engine: 'own' })).body;
    assert.equal(answer.engine, 'own', provider);
    assert.equal(answer.reply, 'Dal is planned.', provider);
    assert.equal(answer.state.session.dishId, 'dal-tadka', provider);
    assert.equal(sent.length, 2, provider);
    assert.equal(sent[0].address, url);
    assert.ok(sent[0].init.headers[header].includes('test-only-key'), provider);
    assert.ok(!sent[0].init.body.includes('test-only-key'), 'the key is never part of the request body');
  }
});

test('own AI: a refused key falls back to built-in commands and says why; removing the key forgets it', async () => {
  const storage = memoryStorage();
  const backend = createBrowserBackend({
    storage,
    aiFetch: async () => new Response('{"error":{"message":"bad key"}}', { status: 401 }),
  });
  assert.equal((await backend.request('/api/state')).body.provider.ownAI, undefined);
  backend.setAI(settingsFor('openai'));
  assert.equal((await backend.request('/api/state')).body.provider.ownAI, 'OpenAI');
  assert.ok(!('key' in backend.aiChoice()), 'the key is not handed back to the page');
  const answer = (await chat(backend, 'Make dal for 3', { engine: 'own' })).body;
  assert.equal(answer.fallback, 'offline');
  assert.match(answer.fallbackReason, /OpenAI refused your API key/);
  assert.equal(answer.state.session.dishId, 'dal-tadka');
  backend.setAI(null);
  assert.equal((await backend.request('/api/state')).body.provider.ownAI, undefined);
  assert.equal(storage.getItem('sophia-own-ai'), null);
});

test('own AI: settings are checked before they are saved', async () => {
  const backend = createBrowserBackend({ storage: memoryStorage() });
  assert.throws(() => backend.setAI({ provider: 'openai', key: '', model: 'm' }), /Paste your API key/);
  assert.throws(() => backend.setAI({ provider: 'openai', key: 'k', model: '' }), /model name/);
  assert.throws(() => backend.setAI({ provider: 'custom', model: 'm', baseUrl: 'http://example.com/v1' }), /https/);
  backend.setAI({ provider: 'custom', model: 'llama3', baseUrl: 'http://localhost:11434/v1' });
});

test('household: add and remove family members by chat, and plans follow', async () => {
  const backend = createBrowserBackend({ storage: memoryStorage() });
  await backend.request('/api/state');
  await chat(backend, 'add meera to the family');
  await chat(backend, 'Meera loves ghee');
  await chat(backend, 'remove Asha from the family');
  const plan = (await chat(backend, 'Dal for the three of us')).body.state;
  assert.deepEqual(
    plan.session.portions.map(p => `${p.name}:${p.variant}`),
    ['Ravi:spicy', 'Noor:mild', 'Meera:ghee'],
  );
  const twice = await backend.request('/api/household', {
    method: 'POST',
    body: JSON.stringify({ op: 'add', name: 'ravi' }),
  });
  assert.equal(twice.status, 400);
});

test('offline chat: names keep their own finish, and everyday questions are answered', async () => {
  const backend = createBrowserBackend({ storage: memoryStorage() });
  await backend.request('/api/state');
  const plan = await chat(backend, 'Dal for the three of us. Noor likes it spicy and Ravi wants just ghee');
  assert.deepEqual(
    plan.body.state.session.portions.map(p => p.variant),
    ['mild', 'ghee', 'spicy'],
  );
  assert.match((await chat(backend, 'who gets what?')).body.reply, /Noor gets red chilli tadka/);
  assert.match((await chat(backend, 'how long does this take?')).body.reply, /About \d+ minutes/);
  assert.match((await chat(backend, 'what ingredients do I need?')).body.reply, /toor dal/i);
  const mild = await chat(backend, "Actually Noor doesn't want chilli tonight");
  assert.equal(mild.body.state.session.portions[2].variant, 'mild');
  for (let i = 0; i < 3; i++) await chat(backend, 'done');
  assert.match((await chat(backend, 'Can you take the onion out?')).body.error, /already been added/);
});
