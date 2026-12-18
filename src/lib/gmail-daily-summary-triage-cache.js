/**
 * Remember Daily Summary classifications so a later scan does not send the
 * same message to Claude again. Obvious junk and successful model judgments
 * are stored. A message the model never successfully judged is left out, so
 * the next scan can retry it.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function gmailDailySummaryTriageCachePath(env = process.env) {
  const override = String(env.GMAIL_DAILY_SUMMARY_TRIAGE_CACHE_PATH || '').trim();
  if (override) return path.isAbsolute(override) ? override : path.join(root, override);
  return path.join(root, 'data', 'gmail-daily-summary-triage.json');
}

/**
 * @param {unknown} raw
 * @returns {{ category: string, importance: number, why: string } | null}
 */
function cleanRow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const category = String(/** @type {{ category?: unknown }} */ (raw).category || '').trim();
  if (!category) return null;
  const importance = Number(/** @type {{ importance?: unknown }} */ (raw).importance);
  const why = String(/** @type {{ why?: unknown }} */ (raw).why || '').trim().slice(0, 200);
  return {
    category,
    importance: Number.isFinite(importance) ? importance : 0.5,
    why,
  };
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<Map<string, { category: string, importance: number, why: string }>>}
 */
export async function loadDailySummaryTriageCache(env = process.env) {
  /** @type {Map<string, { category: string, importance: number, why: string }>} */
  const out = new Map();
  try {
    const raw = await readFile(gmailDailySummaryTriageCachePath(env), 'utf8');
    const parsed = JSON.parse(raw);
    const byKey = parsed && typeof parsed === 'object' ? /** @type {{ byKey?: unknown }} */ (parsed).byKey : null;
    if (!byKey || typeof byKey !== 'object') return out;
    for (const [key, row] of Object.entries(byKey)) {
      const id = String(key || '').trim();
      const clean = cleanRow(row);
      if (!id || !clean) continue;
      out.set(id, clean);
    }
  } catch (e) {
    if (/** @type {{ code?: string }} */ (e).code !== 'ENOENT') {
      console.warn('[daily-summary] triage cache unreadable:', e?.message || e);
    }
  }
  return out;
}

/**
 * Merge new judgments into the cache and drop entries older than two weeks.
 * @param {Array<{ key: string, category: string, importance: number, why: string }>} entries
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function saveDailySummaryTriageCache(entries, env = process.env) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) return;
  const file = gmailDailySummaryTriageCachePath(env);
  /** @type {Record<string, { category: string, importance: number, why: string, at: string }>} */
  let byKey = {};
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.byKey && typeof parsed.byKey === 'object') {
      byKey = parsed.byKey;
    }
  } catch {
    byKey = {};
  }
  const now = new Date().toISOString();
  const nowMs = Date.now();
  for (const entry of list) {
    const key = String(entry?.key || '').trim();
    const clean = cleanRow(entry);
    if (!key || !clean) continue;
    byKey[key] = { ...clean, at: now };
  }
  for (const [key, row] of Object.entries(byKey)) {
    const at = Date.parse(String(row?.at || ''));
    if (!Number.isFinite(at) || nowMs - at > MAX_AGE_MS) delete byKey[key];
  }
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, `${JSON.stringify({ version: 1, byKey }, null, 2)}\n`, 'utf8');
  await rename(tmp, file);
}
