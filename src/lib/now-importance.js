/**
 * Personal importance file. Ranking reads it and does not rewrite goal statements
 * in the goal file. This module may create the markdown once, when it is missing.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeGoal } from './now-model.js';
import { DECISION_TREE } from './now-score.js';

const PKG_ROOT = path.join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

const TEMPLATE = `# What to work on next

Now reads this file when it picks the next sitting and when it sorts a new note.
Edit the values after the colons. Leave the \`##\` heading lines as they are.

The heading under Floors or Aims is the goal statement. The \`id\` line keeps that heading tied to the goal if you reword it. Leave \`id\` alone.

A sitting moves up or down with the goal it is tied to. A sitting with no floor and no aim does not move because of a date in this file. It reaches the top when you pin it or when you start it. To make a date matter, add a floor on the Now tab, then set \`due\` and \`warn days\` on that floor here.

\`stake\` is the consequence. It is there so you can see what is at risk. It does not change the order unless \`stake changes rank\` is \`yes\`. Even then, only a dollar amount in the stake line counts.

Goals listed here use these values. A goal that is only on the Now tab keeps the values from the tab until you add a heading for it. Removing a heading returns that goal to the tab's values.

The notes at the bottom are read when a new note is sorted. They do not reorder sittings by themselves.

## How the order is decided

A sitting already in progress stays first when \`in progress stays first\` is \`yes\`.
A pin stays next when \`pin beats the ranking\` is \`yes\`. The reason on the board stays "You moved this ahead of the ranking."
A floor inside its warning window, or a floor marked promise due, beats every aim when \`floors beat aims\` is \`yes\`. Past dates count as inside the window. The soonest date wins when \`soonest floor wins\` is \`yes\`.
If no floor is in danger, aims rank by the line \`then rank aims by\`. Weight is the number on the aim. Slip is how long its signal has been getting worse.
An aim with no signal stays off the board when \`missing signal stays off the board\` is \`yes\`.
A missing target does not change order unless \`missing target changes rank\` is \`yes\`. Then an aim with no target ranks after an aim of the same weight that has one.
Agent-owned sittings stay in the side lane. They are not in this order.

- floors beat aims: yes
- soonest floor wins: yes
- then rank aims by: weight, then slip
- stake changes rank: no
- missing signal stays off the board: yes
- missing target changes rank: no
- pin beats the ranking: yes
- in progress stays first: yes
- default warn days: 7

## Floors

<!-- goals:floors -->

## Aims

<!-- goals:aims -->

## Notes for the project manager

Write judgment the numbers cannot hold. One fact per line.
`;

const DEFAULT_POLICY = {
  floorsBeatAims: true,
  soonestFloorWins: true,
  aimOrder: 'weight-then-slip',
  stakeChangesRank: false,
  missingSignalOffBoard: true,
  missingTargetChangesRank: false,
  pinBeatsRanking: true,
  inProgressStaysFirst: true,
  defaultWarnDays: 7,
};

export function nowImportancePath(env = process.env) {
  const override = String(env.NOW_IMPORTANCE_PATH || '').trim();
  if (override) return path.isAbsolute(override) ? override : path.join(PKG_ROOT, override);
  return path.join(PKG_ROOT, 'data/now-importance.md');
}

/**
 * @param {string} text
 */
export function parseImportanceMarkdown(text) {
  const src = String(text || '').replace(/\r\n/g, '\n');
  const chunks = src.split(/^## /m).slice(1);
  /** @type {Record<string, string>} */
  const sections = {};
  for (const chunk of chunks) {
    const nl = chunk.indexOf('\n');
    const title = (nl === -1 ? chunk : chunk.slice(0, nl)).trim().toLowerCase();
    const body = nl === -1 ? '' : chunk.slice(nl + 1);
    sections[title] = body;
  }
  const policy = parsePolicy(sections['how the order is decided'] || '');
  const floors = parseGoals(sections.floors || '', 'floor');
  const aims = parseGoals(sections.aims || '', 'aim');
  const notes = String(sections['notes for the project manager'] || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim()
    .slice(0, 4000);
  return { policy, floors, aims, notes };
}

/**
 * @param {string} body
 */
function parsePolicy(body) {
  const policy = { ...DEFAULT_POLICY };
  for (const line of fieldLines(body)) {
    const key = line.key;
    const value = line.value;
    if (key === 'floors beat aims') policy.floorsBeatAims = yesNo(value, policy.floorsBeatAims);
    else if (key === 'soonest floor wins') policy.soonestFloorWins = yesNo(value, policy.soonestFloorWins);
    else if (key === 'then rank aims by') policy.aimOrder = aimOrder(value);
    else if (key === 'stake changes rank') policy.stakeChangesRank = yesNo(value, policy.stakeChangesRank);
    else if (key === 'missing signal stays off the board') {
      policy.missingSignalOffBoard = yesNo(value, policy.missingSignalOffBoard);
    } else if (key === 'missing target changes rank') {
      policy.missingTargetChangesRank = yesNo(value, policy.missingTargetChangesRank);
    } else if (key === 'pin beats the ranking') policy.pinBeatsRanking = yesNo(value, policy.pinBeatsRanking);
    else if (key === 'in progress stays first') policy.inProgressStaysFirst = yesNo(value, policy.inProgressStaysFirst);
    else if (key === 'default warn days') {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0 && n <= 365) policy.defaultWarnDays = Math.round(n);
    }
  }
  return policy;
}

/**
 * @param {string} body
 * @param {'floor' | 'aim'} kind
 */
function parseGoals(body, kind) {
  const cleaned = body.replace(/<!--[\s\S]*?-->/g, '\n');
  const parts = cleaned.split(/^### /m).slice(1);
  /** @type {Record<string, unknown>[]} */
  const rows = [];
  for (const part of parts) {
    const nl = part.indexOf('\n');
    const statement = (nl === -1 ? part : part.slice(0, nl)).trim();
    if (!statement) continue;
    const fields = Object.fromEntries(fieldLines(nl === -1 ? '' : part.slice(nl + 1)).map((row) => [row.key, row.value]));
    /** @type {Record<string, unknown>} */
    const row = { kind, statement };
    if (fields.id) row.id = fields.id;
    if (kind === 'floor') {
      if ('due' in fields) row.due = fields.due;
      if ('warn days' in fields) row.warnDays = fields['warn days'];
      if ('promise' in fields) row.promise = fields.promise;
      if ('promise due' in fields) row.promiseDue = yesNo(fields['promise due'], false);
      if ('stake' in fields) row.stake = fields.stake;
    } else {
      if ('weight' in fields) row.weight = fields.weight;
      if ('signal' in fields || 'direction' in fields || 'unit' in fields) {
        row.signal = {
          label: fields.signal || '',
          direction: fields.direction === 'down' ? 'down' : 'up',
          unit: fields.unit || 'count',
        };
      }
      if ('target' in fields || 'target unit' in fields || 'horizon' in fields) {
        row.target = {
          value: fields.target || '',
          unit: fields['target unit'] || '$',
          horizon: fields.horizon || 'this year',
        };
      }
    }
    rows.push(row);
  }
  return rows;
}

/**
 * @param {string} body
 */
function fieldLines(body) {
  /** @type {{ key: string, value: string }[]} */
  const rows = [];
  for (const line of String(body || '').split('\n')) {
    const match = line.match(/^\s*-\s+([^:]+):\s*(.*)$/);
    if (!match) continue;
    rows.push({ key: match[1].trim().toLowerCase(), value: match[2].trim() });
  }
  return rows;
}

/**
 * @param {string} value
 * @param {boolean} fallback
 */
function yesNo(value, fallback) {
  const s = String(value || '').trim().toLowerCase();
  if (s === 'yes' || s === 'true' || s === 'y') return true;
  if (s === 'no' || s === 'false' || s === 'n') return false;
  return fallback;
}

/**
 * @param {string} value
 */
function aimOrder(value) {
  const s = String(value || '').toLowerCase();
  const slip = s.indexOf('slip');
  const weight = s.indexOf('weight');
  if (slip !== -1 && weight !== -1 && slip < weight) return 'slip-then-weight';
  return 'weight-then-slip';
}

/**
 * Overlay file values onto goals. Goals the file does not mention are kept.
 * Does not mutate the input list.
 * @param {Record<string, unknown>[]} goals
 * @param {{ floors?: Record<string, unknown>[], aims?: Record<string, unknown>[] }} importance
 */
export function applyNowImportance(goals, importance) {
  const list = (Array.isArray(goals) ? goals : []).map((goal) => structuredClone(goal));
  const rows = [...(importance?.floors || []), ...(importance?.aims || [])];
  /** @type {Set<Record<string, unknown>>} */
  const used = new Set();
  /** @type {Record<string, unknown>[]} */
  const next = [];
  for (const row of rows) {
    const match = list.find((goal) => {
      if (used.has(goal)) return false;
      if (row.id && goal.id === row.id) return true;
      return !row.id
        && goal.kind === row.kind
        && String(goal.statement || '').trim().toLowerCase() === String(row.statement || '').trim().toLowerCase();
    });
    if (!match) {
      const created = normalizeGoal(row);
      if (created) next.push(created);
      continue;
    }
    used.add(match);
    next.push(mergeGoal(match, row));
  }
  for (const goal of list) {
    if (!used.has(goal)) next.push(goal);
  }
  return next;
}

/**
 * @param {Record<string, unknown>} goal
 * @param {Record<string, unknown>} row
 */
function mergeGoal(goal, row) {
  const raw = { ...goal, statement: row.statement || goal.statement };
  if (row.kind === 'floor' || goal.kind === 'floor') {
    if ('due' in row) raw.due = row.due;
    if ('warnDays' in row) raw.warnDays = row.warnDays;
    if ('promise' in row) raw.promise = row.promise;
    if ('promiseDue' in row) raw.promiseDue = row.promiseDue;
    if ('stake' in row) {
      const same = String(row.stake || '') === String(goal.stake?.text || '');
      raw.stake = same ? goal.stake : row.stake;
    }
  } else {
    if ('weight' in row) raw.weight = row.weight;
    if (row.signal) {
      raw.signal = {
        label: row.signal.label || goal.signal?.label || '',
        unit: row.signal.unit || goal.signal?.unit || 'count',
        direction: row.signal.direction === 'down' ? 'down' : 'up',
      };
    }
    if (row.target) {
      raw.target = {
        value: row.target.value === '' || row.target.value == null ? goal.target?.value : row.target.value,
        unit: row.target.unit || goal.target?.unit || '$',
        horizon: row.target.horizon || goal.target?.horizon || 'this year',
      };
    }
  }
  return normalizeGoal(raw) || goal;
}

/**
 * @param {Record<string, unknown>[]} goals
 */
export function renderImportanceMarkdown(template, goals) {
  const floors = (goals || []).filter((goal) => goal.kind === 'floor').map(renderFloor).join('\n');
  const aims = (goals || []).filter((goal) => goal.kind === 'aim').map(renderAim).join('\n');
  return template
    .replace('<!-- goals:floors -->', floors.trim() || '_None yet._')
    .replace('<!-- goals:aims -->', aims.trim() || '_None yet._');
}

/**
 * @param {Record<string, unknown>} goal
 */
function renderFloor(goal) {
  const stake = goal.stake?.text ? String(goal.stake.text).replace(/\s+/g, ' ') : '';
  return [
    `### ${goal.statement}`,
    `- id: ${goal.id}`,
    `- due: ${goal.due || ''}`,
    `- warn days: ${goal.warnDays ?? 7}`,
    `- promise: ${goal.promise || ''}`,
    `- promise due: ${goal.promiseDue ? 'yes' : 'no'}`,
    `- stake: ${stake}`,
    '',
  ].join('\n');
}

/**
 * @param {Record<string, unknown>} goal
 */
function renderAim(goal) {
  const signal = goal.signal || {};
  const target = goal.target || {};
  return [
    `### ${goal.statement}`,
    `- id: ${goal.id}`,
    `- weight: ${goal.weight ?? 1}`,
    `- signal: ${signal.label || ''}`,
    `- direction: ${signal.direction === 'down' ? 'down' : 'up'}`,
    `- unit: ${signal.unit || 'count'}`,
    `- target: ${target.value ?? ''}`,
    `- target unit: ${target.unit || '$'}`,
    `- horizon: ${target.horizon || 'this year'}`,
    '',
  ].join('\n');
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function loadNowImportance(env = process.env) {
  try {
    const text = await readFile(nowImportancePath(env), 'utf8');
    return parseImportanceMarkdown(text);
  } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) {
      return parseImportanceMarkdown(renderImportanceMarkdown(TEMPLATE, []));
    }
    throw e;
  }
}

/**
 * Create the file from current goals when it is missing. Later edits are left alone.
 * @param {Record<string, unknown>[]} goals
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function ensureNowImportance(goals, env = process.env) {
  const filePath = nowImportancePath(env);
  try {
    const text = await readFile(filePath, 'utf8');
    return parseImportanceMarkdown(text);
  } catch (e) {
    if (!e || (e.code !== 'ENOENT' && e.code !== 'ENOTDIR')) throw e;
  }
  const text = renderImportanceMarkdown(TEMPLATE, goals || []);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, text.endsWith('\n') ? text : `${text}\n`, 'utf8');
  return parseImportanceMarkdown(text);
}

/**
 * Replace the notes section with the morning brief. Policy and goals stay.
 * @param {string} brief
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function saveExecutiveBrief(brief, env = process.env) {
  const clean = String(brief || '').replace(/\s+/g, ' ').trim().slice(0, 600);
  if (!clean) return;
  const filePath = nowImportancePath(env);
  let text = '';
  try {
    text = await readFile(filePath, 'utf8');
  } catch (e) {
    if (!e || (e.code !== 'ENOENT' && e.code !== 'ENOTDIR')) throw e;
    text = renderImportanceMarkdown(TEMPLATE, []);
  }
  const block = `## Notes for the project manager\n\n${clean}\n`;
  const next = /## Notes for the project manager\n[\s\S]*$/.test(text)
    ? text.replace(/## Notes for the project manager\n[\s\S]*$/, block)
    : `${text.trim()}\n\n${block}`;
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, next.endsWith('\n') ? next : `${next}\n`, 'utf8');
}

/**
 * Put the decision tree at the top of the order section once.
 * Floors, aims, and notes stay.
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function ensureDecisionTree(env = process.env) {
  const filePath = nowImportancePath(env);
  let text = '';
  try {
    text = await readFile(filePath, 'utf8');
  } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return;
    throw e;
  }
  if (text.includes('<!-- decision-tree -->')) return;
  const lines = DECISION_TREE.split('\n').map((line, i) => `${i + 1}. ${line}`).join('\n');
  const block = `<!-- decision-tree -->\n${lines}\n\n`;
  const next = text.replace('## How the order is decided\n', `## How the order is decided\n\n${block}`);
  if (next === text) return;
  await writeFile(filePath, next, 'utf8');
}
