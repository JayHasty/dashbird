/**
 * Small Claude model for Dashbird chat calls. Override with ANTHROPIC_MODEL.
 * Haiku is the low-cost frontier model on the Anthropic account.
 */
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const DEFAULT_MODEL = 'claude-haiku-4-5';

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function anthropicApiKey(env = process.env) {
  return String(env.ANTHROPIC_API_KEY || '').trim();
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function anthropicModel(env = process.env) {
  return String(env.ANTHROPIC_MODEL || '').trim() || DEFAULT_MODEL;
}

/**
 * @param {string} text
 */
function redactSecrets(text) {
  return String(text || '')
    .replace(/\bsk-ant-[A-Za-z0-9_-]+\b/g, '[redacted]')
    .replace(/\b[a-f0-9]{24,}\b/gi, '[redacted]');
}

/**
 * @param {unknown} content
 * @returns {string | Array<{ type: string, text?: string, source?: object }>}
 */
function toAnthropicContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return String(content ?? '');
  /** @type {Array<{ type: string, text?: string, source?: object }>} */
  const blocks = [];
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'text') {
      blocks.push({ type: 'text', text: String(part.text || '') });
      continue;
    }
    if (part.type === 'image_url') {
      const url = String(part.image_url?.url || '').trim();
      const match = url.match(/^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/);
      if (!match) continue;
      blocks.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: match[1],
          data: match[2].replace(/\s+/g, ''),
        },
      });
    }
  }
  return blocks.length ? blocks : '';
}

/**
 * @param {Array<{ role?: string, content?: unknown }>} messages
 */
function toAnthropicMessages(messages) {
  /** @type {string[]} */
  const system = [];
  /** @type {Array<{ role: 'user' | 'assistant', content: string | object[] }>} */
  const out = [];
  for (const msg of messages || []) {
    const role = String(msg?.role || '').trim();
    const content = toAnthropicContent(msg?.content);
    if (!content || (Array.isArray(content) && !content.length)) continue;
    if (role === 'system') {
      system.push(typeof content === 'string' ? content : content.map((b) => b.text || '').join('\n'));
      continue;
    }
    const mapped = role === 'assistant' ? 'assistant' : 'user';
    const prev = out[out.length - 1];
    if (prev && prev.role === mapped && typeof prev.content === 'string' && typeof content === 'string') {
      prev.content = `${prev.content}\n\n${content}`;
      continue;
    }
    out.push({ role: mapped, content });
  }
  if (!out.length || out[0].role !== 'user') {
    out.unshift({ role: 'user', content: 'Continue.' });
  }
  return { system: system.filter(Boolean).join('\n\n'), messages: out };
}

/**
 * OpenAI-style messages in, text out. JSON callers parse the text themselves.
 * @param {NodeJS.ProcessEnv} env
 * @param {Array<{ role?: string, content?: unknown }>} messages
 * @param {{ maxTokens?: number, temperature?: number, timeoutMs?: number }} [opts]
 * @returns {Promise<{ ok: true, content: string, model: string } | { ok: false, error: string, detail?: string }>}
 */
export async function anthropicChat(env, messages, opts = {}) {
  const key = anthropicApiKey(env);
  if (!key) return { ok: false, error: 'anthropic_not_configured' };
  const model = anthropicModel(env);
  const maxTokens = Math.min(Math.max(Number(opts.maxTokens) || 2500, 64), 8000);
  const timeoutMs = Math.min(Math.max(Number(opts.timeoutMs) || 90_000, 5_000), 120_000);
  const temperature = Number.isFinite(Number(opts.temperature)) ? Number(opts.temperature) : 0.2;
  const built = toAnthropicMessages(messages);
  /** @type {Record<string, unknown>} */
  const body = {
    model,
    max_tokens: maxTokens,
    temperature,
    messages: built.messages,
  };
  if (built.system) body.system = built.system;

  let r;
  try {
    r = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    return { ok: false, error: 'anthropic_unreachable', detail: redactSecrets(String(e?.message || e)).slice(0, 180) };
  }
  const text = await r.text().catch(() => '');
  if (!r.ok) {
    let detail = '';
    try {
      const j = JSON.parse(text);
      detail = String(j?.error?.message || j?.message || '').replace(/\s+/g, ' ').trim();
    } catch {
      detail = text.replace(/\s+/g, ' ').trim();
    }
    return {
      ok: false,
      error: `anthropic_http_${r.status}`,
      detail: redactSecrets(detail).slice(0, 180),
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'anthropic_bad_response' };
  }
  const blocks = Array.isArray(parsed?.content) ? parsed.content : [];
  const content = blocks
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim();
  if (!content) return { ok: false, error: 'empty_completion' };
  return { ok: true, content, model: String(parsed?.model || model) };
}
