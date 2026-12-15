/**
 * What matters, remembered from what you type. Ranking reads this. It does not
 * rewrite goal statements.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = path.join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

export const VALUE_DIMENSIONS = [
  { id: 'money', label: 'Money in or out', weight: 9, hints: 'money|bank|pay|paid|bill|tax|invoice|income|earn|\\$|fee' },
  { id: 'harm', label: 'A penalty, claim, or filing gets worse', weight: 8, hints: 'tax|lien|penalty|claim|usaa|legal|irs|1099|fine' },
  { id: 'people', label: 'Someone is waiting', weight: 7, hints: 'oscar|susan|client|\\brm\\b|waiting|they need' },
  { id: 'health', label: 'Health', weight: 6, hints: 'kaiser|doctor|health|clinic|appointment' },
  { id: 'career', label: 'Work you can show', weight: 8, hints: 'portfolio|linkedin|career|profile|job|resume' },
  { id: 'home', label: 'The house', weight: 4, hints: 'house|couch|rent|western|landlord' },
  { id: 'build', label: 'The van and making things', weight: 3, hints: 'ambo|van|door|lights|desk|build' },
  { id: 'ideas', label: 'Ideas that are not real yet', weight: 2, hints: 'idea|venture|earring|brainstorm' },
];

export function nowValuesPath(env = process.env) {
  const override = String(env.NOW_VALUES_PATH || '').trim();
  if (override) return path.isAbsolute(override) ? override : path.join(PKG_ROOT, override);
  return path.join(PKG_ROOT, 'data/now-values.json');
}

export function defaultValues() {
  return {
    dimensions: VALUE_DIMENSIONS.map((row) => ({ id: row.id, label: row.label, weight: row.weight, hints: row.hints })),
    boosts: [],
    lessons: [],
    moneyFacts: [],
    heard: null,
  };
}

/**
 * @param {unknown} raw
 */
export function normalizeValues(raw) {
  const base = defaultValues();
  if (!raw || typeof raw !== 'object') return base;
  const saved = new Map((Array.isArray(raw.dimensions) ? raw.dimensions : []).map((row) => [row.id, row]));
  base.dimensions = VALUE_DIMENSIONS.map((row) => {
    const prior = saved.get(row.id);
    const weight = Number(prior?.weight);
    return {
      id: row.id,
      label: row.label,
      hints: row.hints,
      weight: Number.isFinite(weight) ? Math.max(1, Math.min(12, Math.round(weight))) : row.weight,
    };
  });
  base.boosts = (Array.isArray(raw.boosts) ? raw.boosts : [])
    .map((row) => ({
      phrase: String(row?.phrase || '').trim().slice(0, 80),
      amount: Math.max(-20, Math.min(20, Math.round(Number(row?.amount) || 0))),
    }))
    .filter((row) => row.phrase && row.amount)
    .slice(-30);
  base.lessons = (Array.isArray(raw.lessons) ? raw.lessons : [])
    .map((row) => ({
      at: String(row?.at || ''),
      from: String(row?.from || '').slice(0, 240),
      lesson: String(row?.lesson || '').slice(0, 300),
    }))
    .filter((row) => row.lesson)
    .slice(-40);
  base.moneyFacts = (Array.isArray(raw.moneyFacts) ? raw.moneyFacts : [])
    .map((row) => ({
      text: String(row?.text || '').slice(0, 200),
      amount: Number(row?.amount) || 0,
      direction: row?.direction === 'out' ? 'out' : 'in',
      every: row?.every === 'month' ? 'month' : 'once',
    }))
    .filter((row) => row.amount)
    .slice(-40);
  if (raw.heard && raw.heard.reply) {
    base.heard = {
      at: String(raw.heard.at || ''),
      kind: String(raw.heard.kind || ''),
      reply: String(raw.heard.reply || '').slice(0, 300),
    };
  }
  return base;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function loadNowValues(env = process.env) {
  try {
    return normalizeValues(JSON.parse(await readFile(nowValuesPath(env), 'utf8')));
  } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return defaultValues();
    throw e;
  }
}

/**
 * @param {ReturnType<typeof defaultValues>} values
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function saveNowValues(values, env = process.env) {
  const filePath = nowValuesPath(env);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(normalizeValues(values), null, 2), 'utf8');
}
