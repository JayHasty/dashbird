/**
 * JSON chat helper. Calls the Anthropic account (Claude Haiku) and parses one object.
 * The export name stays so existing callers keep working.
 */
import { anthropicChat } from './anthropic-chat.js';

/** @type {number} */
let rateLimitUntilMs = 0;

/**
 * @param {unknown} content
 */
function extractJsonObject(content) {
  const raw = String(content || '').trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(raw.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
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
  if (!opts.ignoreRateLimit && Date.now() < rateLimitUntilMs) {
    return { ok: false, error: 'anthropic_http_429' };
  }
  const chat = await anthropicChat(env, messages, {
    maxTokens: opts.maxTokens,
    timeoutMs: opts.timeoutMs,
    temperature: 0.2,
  });
  if (!chat.ok) {
    if (chat.detail) console.warn(`[anthropic] ${chat.error}: ${chat.detail}`);
    if (chat.error === 'anthropic_http_429') {
      rateLimitUntilMs = Date.now() + 60_000;
    }
    return { ok: false, error: chat.error };
  }
  const parsed = extractJsonObject(chat.content);
  if (!parsed || typeof parsed !== 'object') return { ok: false, error: 'parse_failed' };
  rateLimitUntilMs = 0;
  return { ok: true, parsed, model: chat.model };
}

/** @returns {number} */
export function openRouterRateLimitUntilMs() {
  return rateLimitUntilMs;
}

/**
 * @param {number} untilMs
 */
export function bumpOpenRouterRateLimit(untilMs) {
  if (Number.isFinite(untilMs) && untilMs > rateLimitUntilMs) {
    rateLimitUntilMs = untilMs;
  }
}
