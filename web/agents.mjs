/** "Bring your own AI": the visitor's chosen model, called straight from their browser with their own key.
 * Same instruction, tools and kitchen engine as the other agents: a model may only request tools. */
import { compactContext, conversation, INSTRUCTION } from '../src/bedrock.mjs';
import { runGeminiAgent } from '../src/gemini.mjs';

const MAX_TOOL_ROUNDS = 4;
const MAX_TOOLS_PER_ROUND = 4;
const MAX_TOOL_RESULT = 4000;

export const PROVIDERS = {
  gemini: { label: 'Gemini', format: 'gemini', host: 'Google', model: 'gemini-3.5-flash-lite' },
  openai: { label: 'OpenAI', format: 'openai', host: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  anthropic: { label: 'Claude', format: 'anthropic', host: 'Anthropic', model: 'claude-haiku-5-5' },
  openrouter: { label: 'OpenRouter', format: 'openai', host: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
  groq: { label: 'Groq', format: 'openai', host: 'Groq', baseUrl: 'https://api.groq.com/openai/v1' },
  mistral: { label: 'Mistral', format: 'openai', host: 'Mistral', baseUrl: 'https://api.mistral.ai/v1' },
  custom: { label: 'Custom', format: 'openai', host: 'the address you enter' },
};

/** Check what the visitor typed. Returns the settings to store, or throws a message to show them. */
export function aiSettings({ provider, key, model, baseUrl } = {}) {
  const preset = Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : null;
  if (!preset) throw new Error('Choose an AI provider.');
  const settings = {
    provider,
    key: String(key || '').trim(),
    model: String(model || '').trim() || preset.model || '',
  };
  // A model running on your own computer often needs no key.
  if (!settings.key && provider !== 'custom') throw new Error('Paste your API key.');
  if (/\s/.test(settings.key)) throw new Error('An API key has no spaces. Paste the key only.');
  if (!/^[\w.:/-]{1,100}$/.test(settings.model))
    throw new Error('Enter the model name exactly as your provider writes it.');
  if (provider === 'custom') {
    let url;
    try {
      url = new URL(String(baseUrl || '').trim());
    } catch {
      throw new Error('Enter the API address, for example https://example.com/v1');
    }
    const local = ['localhost', '127.0.0.1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))
      throw new Error('The API address must start with https:// (http:// only for localhost).');
    settings.baseUrl = url.href.replace(/\/+$/, '');
  }
  return settings;
}

const failure = (message, cause) => Object.assign(new Error(message), { status: 502, cause });

async function post(fetchImpl, url, headers, body, name) {
  let response, data;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45000),
    });
    data = await response.json().catch(() => ({}));
  } catch (error) {
    throw failure(
      error.name === 'TimeoutError' || error.name === 'AbortError'
        ? `${name} took too long to answer.`
        : `${name} could not be reached from this browser.`,
      error,
    );
  }
  if (!response.ok) {
    const why =
      response.status === 401 || response.status === 403
        ? `${name} refused your API key.`
        : response.status === 404
          ? `${name} does not know that model or address.`
          : response.status === 429
            ? `${name} says you are out of quota or sending too fast.`
            : `${name} refused the request (${response.status}).`;
    throw failure(why, new Error(String(data?.error?.message || response.status).slice(0, 300)));
  }
  return data;
}

/** Run one requested tool through the engine and return what the model should read. */
async function runTool(name, input, { allowed, execute, index }) {
  let output;
  if (index >= MAX_TOOLS_PER_ROUND) output = { error: 'Too many tool calls at once; this one was skipped.' };
  else if (!allowed.has(name)) output = { error: 'There is no tool with that name. Nothing was changed.' };
  else {
    try {
      output = await execute(name, input);
    } catch (error) {
      output = { error: String(error?.message || 'The kitchen engine refused this action.').slice(0, 500) };
    }
  }
  const text = JSON.stringify(output ?? {});
  return {
    text: text.length > MAX_TOOL_RESULT ? `${text.slice(0, MAX_TOOL_RESULT)} …(truncated)` : text,
    isError: Boolean(output?.error),
  };
}

const instruction = (context, message) =>
  `${INSTRUCTION}\nContext: ${JSON.stringify(compactContext(context, message))}`;
const turns = (history, message) =>
  conversation(history, message).map(turn => ({ role: turn.role, content: turn.content[0].text }));

/** The OpenAI chat-completions format, which OpenRouter, Groq, Mistral and local servers also speak. */
async function openaiLoop(message, { context, history, tools, execute, beforeCall }, { name, url, key, model, fetch }) {
  const allowed = new Set(tools.map(tool => tool.name));
  const messages = [{ role: 'system', content: instruction(context, message) }, ...turns(history, message)];
  const declarations = tools.map(tool => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
  }));
  for (let round = 0; ; round++) {
    await beforeCall?.();
    const data = await post(
      fetch,
      `${url}/chat/completions`,
      key ? { authorization: `Bearer ${key}` } : {},
      { model, messages, tools: declarations },
      name,
    );
    const answer = data?.choices?.[0]?.message;
    if (!answer) throw failure(`${name} sent an answer Sophia could not read.`);
    const calls = answer.tool_calls || [];
    if (!calls.length || round >= MAX_TOOL_ROUNDS)
      return {
        reply: String(answer.content || '')
          .trim()
          .slice(0, 1000),
      };
    messages.push(answer);
    for (const [index, call] of calls.entries()) {
      let input;
      try {
        input = JSON.parse(call.function?.arguments || '{}');
      } catch {
        input = null;
      }
      const result = await runTool(call.function?.name, input, { allowed, execute, index });
      messages.push({ role: 'tool', tool_call_id: call.id, content: result.text });
    }
  }
}

/** Anthropic's Messages API. Browser calls need the header that allows a visitor's own key. */
async function anthropicLoop(message, { context, history, tools, execute, beforeCall }, { name, key, model, fetch }) {
  const allowed = new Set(tools.map(tool => tool.name));
  const messages = turns(history, message);
  const body = {
    model,
    max_tokens: 1000,
    system: instruction(context, message),
    messages,
    tools: tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.inputSchema })),
  };
  for (let round = 0; ; round++) {
    await beforeCall?.();
    const data = await post(
      fetch,
      'https://api.anthropic.com/v1/messages',
      { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      body,
      name,
    );
    const content = Array.isArray(data?.content) ? data.content : [];
    const calls = content.filter(block => block.type === 'tool_use');
    if (data.stop_reason !== 'tool_use' || !calls.length || round >= MAX_TOOL_ROUNDS) {
      const reply = content
        .filter(block => block.type === 'text')
        .map(block => block.text)
        .join('')
        .trim();
      return { reply: reply.slice(0, 1000) };
    }
    // The model turn goes back unchanged.
    messages.push({ role: 'assistant', content });
    const results = [];
    for (const [index, call] of calls.entries()) {
      const result = await runTool(call.name, call.input, { allowed, execute, index });
      results.push({ type: 'tool_result', tool_use_id: call.id, content: result.text, is_error: result.isError });
    }
    messages.push({ role: 'user', content: results });
  }
}

/** The agent the application calls for the visitor's settings: { label, run(message, tooling) }. */
export function createOwnAgent(settings, { fetch: fetchImpl } = {}) {
  const preset = PROVIDERS[settings.provider];
  const fetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const shared = { name: preset.label, key: settings.key, model: settings.model, fetch };
  return {
    label: preset.label,
    run(message, tooling) {
      if (preset.format === 'gemini')
        return runGeminiAgent(message, tooling, {
          apiKey: settings.key,
          model: settings.model,
          fetch,
          timeoutMs: 20000,
          totalTimeoutMs: 22000,
        });
      if (preset.format === 'anthropic') return anthropicLoop(message, tooling, shared);
      return openaiLoop(message, tooling, { ...shared, url: preset.baseUrl || settings.baseUrl });
    },
  };
}
