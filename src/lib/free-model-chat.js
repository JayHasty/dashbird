/**
 * Dashboard chat and vision. OpenRouter free models only.
 * Text: Gemma 4 31B, then Nemotron 3.5 Lightning.
 * Photos: Gemma 4 31B, then Nemotron 3.5 Super VL.
 * A 429 tries the next model. A pause starts only when every model in the chain is rate-limited.
 * Video Library does not use this module.
 */
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const TEXT_MODELS = Object.freeze([
  'google/gemma-4-31b-it:free',
  'nvidia/nemotron-3.5-lightning:free',
]);
const VISION_MODELS = Object.freeze([
  'google/gemma-4-31b-it:free',
  'nvidia/nemotron-3.5-super-vl:free',
]);
const CHAIN_PAUSE_MS = 45_000;

/** @type {number} */
let rateLimitUntilMs = 0;

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function freeModelConfigured(env = process.env) {
  return Boolean(String(env.OPENROUTER_API_KEY || '').trim());
}

/**
 * @param {unknown} messages
 */
export function freeModelMessagesHaveImage(messages) {
  for (const msg of Array.isArray(messages) ? messages : []) {
    const content = msg && typeof msg === 'object' ? msg.content : null;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (!part || typeof part !== 'object') continue;
      if (part.type === 'image_url' || part.type === 'image') return true;
    }
  }
  return false;
}

/**
 * @param {unknown} messages
 * @param {NodeJS.ProcessEnv} [env]
 */
export function freeModelChain(messages, env = process.env) {
  const vision = freeModelMessagesHaveImage(messages);
  const defaults = vision ? VISION_MODELS : TEXT_MODELS;
  const override = String(
    vision ? env.DASHBOARD_FREE_VISION_MODEL : env.DASHBOARD_FREE_TEXT_MODEL || '',
  ).trim();
  const primary = override.endsWith(':free') ? override : defaults[0];
  return [...new Set([primary, ...defaults])];
}

/** @returns {number} */
export function freeModelRateLimitUntilMs() {
  return rateLimitUntilMs;
}

/**
 * @param {number} untilMs
 */
export function bumpFreeModelRateLimit(untilMs) {
  if (Number.isFinite(untilMs) && untilMs > rateLimitUntilMs) {
    rateLimitUntilMs = untilMs;
  }
}

/**
 * @param {string} error
 */
/**
 * One sentence for a person looking at the screen. Backup jobs keep their
 * heuristic result and show this alongside it.
 * @param {string} error
 * @param {{ backup?: boolean }} [opts]
 */
export function freeModelFailureText(error, opts = {}) {
  const code = String(error || 'model_failed');
  const backup = opts.backup !== false;
  if (code === 'openrouter_http_429') {
    return backup
      ? 'The free model is busy. This used the backup, and the next try will ask the model again.'
      : 'The free model is busy. Nothing was filled in.';
  }
  if (code === 'openrouter_not_configured') {
    return backup
      ? 'OpenRouter is not configured, so this used the backup.'
      : 'OpenRouter is not configured.';
  }
  if (code === 'parse_failed') {
    return backup
      ? 'The free model replied, but the answer was not usable. This used the backup.'
      : 'The free model replied, but the answer was not usable.';
  }
  if (code === 'empty_completion') {
    return backup
      ? 'The free model returned nothing. This used the backup.'
      : 'The free model returned nothing.';
  }
  if (code === 'openrouter_unreachable') {
    return backup
      ? 'The free model could not be reached. This used the backup.'
      : 'The free model could not be reached.';
  }
  return backup
    ? `The free model failed (${code}). This used the backup.`
    : `The free model failed (${code}).`;
}

/**
 * @param {string} error
 */
export function freeModelShouldTryNext(error) {
  if (error === 'openrouter_http_401') return false;
  if (error === 'openrouter_not_configured') return false;
  return true;
}

/**
 * @param {string} text
 */
function redactSecrets(text) {
  return String(text || '')
    .replace(/\bsk-or-v1-[A-Za-z0-9_-]+\b/g, '[redacted]')
    .replace(/\bsk-ant-[A-Za-z0-9_-]+\b/g, '[redacted]');
}

/**
 * @param {unknown} content
 */
function contentText(content) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (!part || typeof part !== 'object') return '';
      if (typeof part.text === 'string') return part.text;
      return '';
    })
    .join('\n')
    .trim();
}

/**
 * @param {object} parsed
 * @param {boolean} json
 */
function completionText(parsed, json) {
  const message = parsed?.choices?.[0]?.message || {};
  const text = contentText(message.content);
  if (text) return text;
  if (!json) return '';
  const reasoning = message.reasoning || message.reasoning_content;
  const extra = typeof reasoning === 'string' ? reasoning.trim() : '';
  if (extra.includes('{') && extra.includes('}')) return extra;
  return '';
}

/**
 * @param {Array<{ role?: string, content?: unknown }>} messages
 */
function toOpenRouterMessages(messages) {
  /** @type {Array<{ role: string, content: unknown }>} */
  const out = [];
  for (const msg of messages || []) {
    const role = String(msg?.role || 'user').trim() || 'user';
    const mapped = role === 'system' || role === 'assistant' || role === 'user' ? role : 'user';
    const content = msg?.content;
    if (content == null) continue;
    if (typeof content === 'string') {
      if (!content.trim()) continue;
      out.push({ role: mapped, content });
      continue;
    }
    if (!Array.isArray(content) || !content.length) continue;
    out.push({ role: mapped, content });
  }
  if (!out.length) out.push({ role: 'user', content: 'Continue.' });
  return out;
}

/**
 * @param {string} model
 * @param {NodeJS.ProcessEnv} env
 * @param {Array<{ role: string, content: unknown }>} messages
 * @param {{ maxTokens: number, temperature: number, timeoutMs: number, xTitle?: string }} opts
 */
async function completeOne(model, env, messages, opts) {
  const key = String(env.OPENROUTER_API_KEY || '').trim();
  let r;
  try {
    r = await fetch(OPENROUTER_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': env.OPENROUTER_HTTP_REFERER || 'http://localhost',
        'X-Title': opts.xTitle || env.OPENROUTER_X_TITLE || 'dashbird',
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: opts.maxTokens,
        temperature: opts.temperature,
        // Nemotron otherwise spends the reply on a thinking trace and leaves no JSON.
        reasoning: { enabled: false },
      }),
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
  } catch (e) {
    return {
      ok: false,
      error: 'openrouter_unreachable',
      detail: redactSecrets(String(e?.message || e)).slice(0, 180),
    };
  }
  const raw = await r.text().catch(() => '');
  if (!r.ok) {
    let detail = '';
    try {
      const j = JSON.parse(raw);
      detail = String(j?.error?.message || j?.message || '').replace(/\s+/g, ' ').trim();
    } catch {
      detail = raw.replace(/\s+/g, ' ').trim();
    }
    return {
      ok: false,
      error: `openrouter_http_${r.status}`,
      detail: redactSecrets(detail).slice(0, 180),
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'openrouter_bad_response' };
  }
  return { ok: true, parsed, model: String(parsed?.model || model) };
}

/**
 * OpenAI-style messages in, text out.
 * @param {NodeJS.ProcessEnv} env
 * @param {Array<{ role?: string, content?: unknown }>} messages
 * @param {{
 *   maxTokens?: number,
 *   temperature?: number,
 *   timeoutMs?: number,
 *   xTitle?: string,
 *   ignoreRateLimit?: boolean,
 *   json?: boolean,
 *   models?: string[],
 * }} [opts]
 * @returns {Promise<{ ok: true, content: string, model: string } | { ok: false, error: string, detail?: string }>}
 */
export async function freeModelChat(env, messages, opts = {}) {
  if (!opts.ignoreRateLimit && Date.now() < rateLimitUntilMs) {
    return { ok: false, error: 'openrouter_http_429' };
  }
  if (!freeModelConfigured(env)) return { ok: false, error: 'openrouter_not_configured' };

  const models = Array.isArray(opts.models) && opts.models.length
    ? opts.models.map((m) => String(m || '').trim()).filter(Boolean)
    : freeModelChain(messages, env);
  const maxTokens = Math.min(Math.max(Number(opts.maxTokens) || 2500, 64), 8000);
  const temperature = Number.isFinite(Number(opts.temperature)) ? Number(opts.temperature) : 0.2;
  const totalTimeout = Math.min(Math.max(Number(opts.timeoutMs) || 90_000, 8_000), 120_000);
  const perModel = Math.min(25_000, Math.max(8_000, Math.floor(totalTimeout / Math.max(models.length, 1))));
  const built = toOpenRouterMessages(messages);

  /** @type {{ ok: false, error: string, detail?: string }} */
  let last = { ok: false, error: 'empty_completion' };
  let saw429 = false;

  for (const model of models) {
    const result = await completeOne(model, env, built, {
      maxTokens,
      temperature,
      timeoutMs: perModel,
      xTitle: opts.xTitle,
    });
    if (!result.ok) {
      last = { ok: false, error: result.error, detail: result.detail };
      if (result.error === 'openrouter_http_429') saw429 = true;
      if (result.detail) console.warn(`[free-model] ${model} ${result.error}: ${result.detail}`);
      if (!freeModelShouldTryNext(result.error)) return last;
      continue;
    }
    const content = completionText(result.parsed, opts.json === true);
    if (!content) {
      last = { ok: false, error: 'empty_completion', detail: model };
      console.warn(`[free-model] ${model} empty completion`);
      continue;
    }
    if (opts.json === true && !(content.includes('{') && content.includes('}'))) {
      last = { ok: false, error: 'parse_failed', detail: model };
      console.warn(`[free-model] ${model} reply was not JSON`);
      continue;
    }
    rateLimitUntilMs = 0;
    return { ok: true, content, model: result.model };
  }

  if (saw429) bumpFreeModelRateLimit(Date.now() + CHAIN_PAUSE_MS);
  console.warn(`[free-model] chain failed: ${last.error}${last.detail ? ` (${last.detail})` : ''}`);
  return last;
}
