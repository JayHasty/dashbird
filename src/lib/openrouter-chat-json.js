/**
 * JSON chat helper. Calls the OpenRouter free-model chain and parses one object.
 */
import {
  bumpFreeModelRateLimit,
  freeModelChat,
  freeModelRateLimitUntilMs,
} from './free-model-chat.js';

/**
 * @param {unknown} content
 */
function extractJsonObject(content) {
  let raw = String(content || '').trim();
  if (!raw) return null;
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence && fence[1]) raw = fence[1].trim();
  try {
    const direct = JSON.parse(raw);
    if (direct && typeof direct === 'object') return direct;
  } catch {
    /* try a nested object */
  }
  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try {
      const sliced = JSON.parse(raw.slice(first, last + 1));
      if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) return sliced;
    } catch {
      /* fall through to bounded scan */
    }
  }
  let attempts = 0;
  let end = raw.length;
  while (end > 0 && attempts < 24) {
    end = raw.lastIndexOf('}', end - 1);
    if (end <= 0) return null;
    let start = raw.lastIndexOf('{', end - 1);
    while (start >= 0 && attempts < 24) {
      attempts += 1;
      try {
        const parsed = JSON.parse(raw.slice(start, end + 1));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      } catch {
        /* keep scanning */
      }
      if (start === 0) break;
      start = raw.lastIndexOf('{', start - 1);
    }
  }
  return null;
}

/**
 * @param {number} status
 */
export function openRouterShouldRetryStatus(status) {
  const s = Number(status);
  if (s === 401) return false;
  if (s === 400 || s === 402 || s === 403 || s === 404 || s === 408 || s === 429) return true;
  if (s >= 500) return true;
  return false;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {Array<{ role: string, content: unknown }>} messages
 * @param {{
 *   ignoreRateLimit?: boolean,
 *   timeoutMs?: number,
 *   models?: string[],
 *   backoff429?: boolean,
 *   xTitle?: string,
 *   maxTokens?: number,
 * }} [opts]
 */
export async function openRouterChatJson(env, messages, opts = {}) {
  const chat = await freeModelChat(env, messages, {
    maxTokens: opts.maxTokens,
    timeoutMs: opts.timeoutMs,
    temperature: 0.2,
    xTitle: opts.xTitle,
    ignoreRateLimit: opts.ignoreRateLimit === true,
    json: true,
    models: opts.models,
  });
  if (!chat.ok) {
    return { ok: false, error: chat.error };
  }
  const parsed = extractJsonObject(chat.content);
  if (!parsed || typeof parsed !== 'object') {
    console.warn(`[free-model] ${chat.model || 'model'} JSON parse failed`);
    return { ok: false, error: 'parse_failed' };
  }
  return { ok: true, parsed, model: chat.model };
}

/** @returns {number} */
export function openRouterRateLimitUntilMs() {
  return freeModelRateLimitUntilMs();
}

/**
 * @param {number} untilMs
 */
export function bumpOpenRouterRateLimit(untilMs) {
  bumpFreeModelRateLimit(untilMs);
}
