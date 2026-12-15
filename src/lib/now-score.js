/**
 * Decision-tree tally. Reads goals, values, and signals. Does not write them.
 * Pin and an in-progress sitting are applied by the ranker after this score.
 */
import { dollarInText } from './now-model.js';

export const DECISION_TREE = [
  'Is a sitting already in progress? It stays first.',
  'Did you pin one? It stays next.',
  'Otherwise tally the sitting.',
  'Score it against each thing that matters.',
  'Add the deadline: how soon it is, and how bad missing it is.',
  'Add the consequence of not doing it.',
  'If money is involved, add how much is gained or lost, and when.',
  'The highest tally is the sitting.',
  'A missing date, dollar, or close call becomes one question.',
  'What you type next is classified: an answer, a task, a value, a ranking, or money. Values and rankings change the next tally.',
].join('\n');

const DAY = 86400000;

/**
 * @param {unknown} due
 * @param {Date} now
 */
function daysUntil(due, now) {
  const s = String(due || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const t = Date.parse(`${s}T12:00:00Z`);
  if (!Number.isFinite(t)) return null;
  return Math.round((t - now.getTime()) / DAY);
}

/**
 * @param {Record<string, unknown>} parent
 */
export function parentBlob(parent) {
  const steps = [...(parent.checklist || []), ...(parent.steps || [])].map((step) => step.text).join(' ');
  return [
    parent.commitment?.title,
    parent.outcome,
    parent.thesis,
    parent.question,
    parent.note,
    parent.deadline,
    steps,
  ].filter(Boolean).join(' ');
}

/**
 * @param {Record<string, unknown>} parent
 * @param {Record<string, unknown> | null} goal
 * @param {ReturnType<import('./now-values.js').defaultValues>} values
 * @param {Date} now
 */
export function scoreParent(parent, goal, values, now) {
  const blob = parentBlob(parent);
  const dimensions = Array.isArray(values?.dimensions) ? values.dimensions : [];
  /** @type {Record<string, number>} */
  const fits = {};
  let valueScore = 0;
  let lead = null;
  for (const dimension of dimensions) {
    const hints = new RegExp(dimension.hints, 'i');
    const fit = hints.test(blob) ? 3 : 0;
    fits[dimension.id] = fit;
    const weighted = fit * (Number(dimension.weight) || 1);
    valueScore += weighted;
    if (fit && (!lead || weighted > lead.weighted)) lead = { ...dimension, weighted };
  }
  let boost = 0;
  for (const row of values?.boosts || []) {
    if (row.phrase && blob.toLowerCase().includes(String(row.phrase).toLowerCase())) boost += row.amount;
  }

  const due = parent.deadline || (goal?.kind === 'floor' ? goal.due : '');
  const days = daysUntil(due, now);
  const serious = /penalty|lien|claim|tax|pay|bill|appointment|shipment|filing/i.test(blob) ? 3 : /waiting|client/i.test(blob) ? 2 : 1;
  let deadlineScore = 0;
  if (days != null) {
    const proximity = days < 0 ? 8 : days <= 7 ? 7 : days <= 30 ? 5 : days <= 120 ? 2 : 1;
    deadlineScore = proximity * serious;
  }
  const stakeText = String(goal?.stake?.text || '');
  let consequence = 1;
  if (/penalty|lien|lose|forfeit|cancel|claim/i.test(`${blob} ${stakeText}`)) consequence = 8;
  else if (lead && (lead.id === 'harm' || lead.id === 'people' || lead.id === 'health')) consequence = 5;
  else if (lead) consequence = 3;

  const dollars = dollarsIn(blob);
  const direction = moneyDirection(blob);
  const money = {
    amount: dollars,
    direction,
    due: due || '',
    timeline: days == null ? '' : days < 0 ? `${Math.abs(days)} days overdue` : days === 0 ? 'today' : `in ${days} days`,
  };
  const moneyScore = dollars == null ? 0 : Math.min(18, Math.round(Math.log10(dollars + 1) * 6));

  const tally = Math.round(valueScore + deadlineScore + consequence * 2 + moneyScore + boost);
  const reason = reasonLine({ lead, days, due, consequence, money, tally });
  return { tally, reason, fits, lead: lead?.id || '', deadlineScore, consequence, money, serious };
}

/**
 * @param {string} blob
 */
function dollarsIn(blob) {
  return dollarInText(blob);
}

/**
 * @param {string} blob
 */
function moneyDirection(blob) {
  if (/\b(pay|bill|penalty|fee|owe|cost|lose|lost)\b/i.test(blob)) return 'out';
  if (/\b(earn|income|paid me|invoice|make money|received|gain)\b/i.test(blob)) return 'in';
  return '';
}

/**
 * @param {{ lead: { label?: string } | null, days: number | null, due: string, consequence: number, money: { amount: number | null, direction: string, timeline: string }, tally: number }} parts
 */
function reasonLine(parts) {
  const bits = [];
  if (parts.lead?.label) bits.push(parts.lead.label);
  if (parts.days != null) {
    const when = parts.days < 0 ? `${Math.abs(parts.days)} days overdue` : parts.days <= 14 ? `due ${parts.due}` : `due ${parts.due}`;
    const bad = parts.consequence >= 8 ? 'missing it keeps costing' : parts.consequence >= 5 ? 'missing it leaves someone or a risk hanging' : 'missing it mostly costs time';
    bits.push(`${when}; ${bad}`);
  } else if (parts.consequence >= 5) {
    bits.push('no date yet, and skipping it has a real cost');
  }
  if (parts.money.amount != null) {
    const way = parts.money.direction === 'out' ? 'out' : parts.money.direction === 'in' ? 'in' : 'at stake';
    bits.push(`$${Math.round(parts.money.amount)} ${way}${parts.money.timeline ? ` ${parts.money.timeline}` : ''}`);
  }
  return bits.join('. ').slice(0, 220) || `Tally ${parts.tally}.`;
}

/**
 * @param {Record<string, unknown>[]} parents
 * @param {Record<string, unknown>[]} goals
 * @param {ReturnType<import('./now-values.js').defaultValues>} values
 * @param {Date} now
 */
export function scoreBoard(parents, goals, values, now) {
  const goalById = new Map((goals || []).map((goal) => [goal.id, goal]));
  /** @type {Record<string, ReturnType<typeof scoreParent>>} */
  const tallies = {};
  const rows = [];
  for (const parent of parents || []) {
    if (parent.status === 'closed') continue;
    const scored = scoreParent(parent, goalById.get(parent.goalId) || null, values, now);
    tallies[parent.id] = scored;
    rows.push({ parent, scored });
  }
  rows.sort((a, b) => b.scored.tally - a.scored.tally);
  return { tallies, ranked: rows, ask: pickQuestion(rows) };
}

/**
 * @param {Array<{ parent: Record<string, unknown>, scored: ReturnType<typeof scoreParent> }>} rows
 */
function pickQuestion(rows) {
  const top = rows.filter((row) => row.parent.commitment?.owner !== 'agent').slice(0, 6);
  for (const row of top) {
    const title = String(row.parent.commitment?.title || row.parent.outcome || 'this').slice(0, 80);
    const blob = parentBlob(row.parent);
    if ((row.scored.fits.money || 0) >= 3 && row.scored.money.amount == null && /pay|bill|tax|invoice|income|earn|fee/i.test(blob)) {
      return {
        prompt: `On “${title}”: is the money coming in or going out, and about how much?`,
        field: 'note',
        parentId: row.parent.id,
        learns: 'money',
      };
    }
    if (!row.parent.deadline && /pay|file|appointment|ship|due|bill/i.test(blob)) {
      return {
        prompt: `What date does “${title}” need to be done, and what happens if that day slips?`,
        field: 'note',
        parentId: row.parent.id,
        learns: 'deadline',
      };
    }
  }
  if (top.length >= 2) {
    const [a, b] = top;
    const gap = a.scored.tally - b.scored.tally;
    if (gap >= 0 && gap <= Math.max(8, a.scored.tally * 0.12) && a.scored.lead && b.scored.lead && a.scored.lead !== b.scored.lead) {
      const aTitle = String(a.parent.commitment?.title || 'the first');
      const bTitle = String(b.parent.commitment?.title || 'the second');
      return {
        prompt: `“${aTitle}” and “${bTitle}” are close. Which should stay ahead, and is that true for similar ones?`,
        field: 'note',
        parentId: a.parent.id,
        learns: 'rank',
        left: aTitle,
        right: bTitle,
      };
    }
  }
  return null;
}

/**
 * @param {ReturnType<typeof scoreBoard>} board
 * @param {Record<string, unknown>[]} goals
 * @param {Array<{ goalId?: string, at?: string, value?: number }>} signals
 * @param {ReturnType<import('./now-values.js').defaultValues>} values
 * @param {Date} now
 */
export function projectIncome(board, goals, signals, values, now) {
  const year = now.getUTCFullYear();
  const aim = (goals || []).find((goal) => goal.kind === 'aim' && /money|income|dollar|earn/i.test(`${goal.statement} ${goal.signal?.label || ''}`));
  const received = (signals || [])
    .filter((row) => aim && row.goalId === aim.id && String(row.at || '').startsWith(String(year)))
    .reduce((sum, row) => sum + (Number(row.value) || 0), 0);
  const start = Date.UTC(year, 0, 1);
  const day = Math.max(1, Math.round((now.getTime() - start) / DAY) + 1);
  const pace = Math.round((received / day) * 365);
  const target = Number(aim?.target?.value);
  /** @type {Array<{ label: string, amount: number, direction: string, timeline: string }>} */
  const lines = [];
  for (const row of board?.ranked || []) {
    if (row.scored.money.amount == null) continue;
    lines.push({
      label: String(row.parent.commitment?.title || 'Sitting'),
      amount: row.scored.money.amount,
      direction: row.scored.money.direction || 'at stake',
      timeline: row.scored.money.timeline,
    });
  }
  for (const fact of values?.moneyFacts || []) {
    const amount = fact.every === 'month' ? fact.amount * 12 : fact.amount;
    lines.push({
      label: fact.text,
      amount,
      direction: fact.direction,
      timeline: fact.every === 'month' ? 'across the year' : 'once',
    });
  }
  const incoming = lines.filter((row) => row.direction === 'in').reduce((sum, row) => sum + row.amount, 0);
  const outgoing = lines.filter((row) => row.direction === 'out').reduce((sum, row) => sum + row.amount, 0);
  return {
    year,
    received: Math.round(received),
    pace,
    target: Number.isFinite(target) ? target : null,
    gap: Number.isFinite(target) ? Math.round(target - pace) : null,
    incoming: Math.round(incoming),
    outgoing: Math.round(outgoing),
    lines: lines.slice(0, 8),
    aim: aim?.statement || '',
  };
}

/**
 * @param {string} text
 * @param {{ prompt?: string } | null} open
 */
export function classifySay(text, open) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return { kind: 'empty' };
  const target = dropTarget(raw);
  if (target) return { kind: 'drop', text: raw, target };
  if (/\b(more important|matters more|matter more|outrank|comes before|ahead of|less important)\b/i.test(raw)) {
    return { kind: 'rank', text: raw };
  }
  if (/\b(i care about|i value|what matters|important to me)\b/i.test(raw)) {
    return { kind: 'value', text: raw };
  }
  const amount = dollarInText(raw) ?? amountIn(raw);
  if (amount != null && /\b(made|earned|income|received|paid me|revenue|spent|rent|salary)\b/i.test(raw)) {
    return { kind: 'money', text: raw, amount, direction: /\b(spent|rent|pay|bill|lost)\b/i.test(raw) ? 'out' : 'in', every: /\b(a month|per month|monthly|\/mo)\b/i.test(raw) ? 'month' : 'once' };
  }
  if (open && raw.length < 220 && !/\b(i need to|remind me|add a task|don't forget|todo)\b/i.test(raw)) {
    return { kind: 'answer', text: raw };
  }
  if (/\b(need to|have to|remind me|don't forget|pick up|call|pay|file|book|install)\b/i.test(raw)) {
    return { kind: 'task', text: raw };
  }
  if (open) return { kind: 'answer', text: raw };
  return { kind: 'note', text: raw };
}

/**
 * A delete order names the sitting. "this" means the sitting the agent just asked about.
 * @param {string} raw
 */
function dropTarget(raw) {
  const match = String(raw || '').match(
    /^(?:please\s+)?(?:can you\s+|could you\s+)?(?:delete|remove|drop|cancel|scratch|forget|get rid of)\b\s*(.*)$/i,
  );
  if (!match) return '';
  let target = match[1].replace(/[.!?]+$/g, '').trim();
  target = target.replace(/^(?:the|this|that|a|an)\s+/i, '');
  target = target.replace(/\s+(?:tasks|task|sittings|sitting|items|item|errands|errand)$/i, '').trim();
  target = target.replace(/^(?:the|a|an)\s+/i, '');
  return target || 'this';
}

/**
 * @param {string} text
 */
function amountIn(text) {
  const match = String(text || '').match(/\b(\d{2,7}(?:\.\d{1,2})?)\b/);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) ? n : null;
}

/**
 * Fold a value, ranking, or money fact into the weights.
 * @param {ReturnType<import('./now-values.js').defaultValues>} values
 * @param {ReturnType<typeof classifySay>} said
 * @param {Record<string, unknown>[]} parents
 */
export function learnFromSay(values, said, parents) {
  const next = {
    ...values,
    dimensions: values.dimensions.map((row) => ({ ...row })),
    boosts: [...(values.boosts || [])],
    lessons: [...(values.lessons || [])],
    moneyFacts: [...(values.moneyFacts || [])],
  };
  const text = String(said.text || '');
  if (said.kind === 'rank') {
    const split = text.split(/\b(?:more important than|matters more than|matter more than|ahead of|comes before|outranks|less important than)\b/i);
    const left = (split[0] || '').replace(/^.*\b(?:put|make|keep)\b/i, '').trim();
    const right = (split[1] || '').trim();
    const less = /less important/i.test(text);
    applyPhrase(next, left, less ? -6 : 8);
    applyPhrase(next, right, less ? 6 : -4);
    bumpDimensions(next, left, less ? -1 : 1);
    bumpDimensions(next, right, less ? 1 : -1);
    const lesson = `${clipPhrase(left) || 'That'} stays ahead of ${clipPhrase(right) || 'the other'} for similar sittings.`;
    next.lessons.push({ at: new Date().toISOString(), from: text.slice(0, 240), lesson });
    next.heard = { at: new Date().toISOString(), kind: 'rank', reply: lesson };
    return next;
  }
  if (said.kind === 'value') {
    bumpDimensions(next, text, 1);
    const hit = next.dimensions.find((row) => new RegExp(row.hints, 'i').test(text));
    const lesson = hit ? `Similar sittings that touch ${hit.label.toLowerCase()} rank higher.` : 'I kept that as a value. I will use it when a sitting matches the words.';
    next.lessons.push({ at: new Date().toISOString(), from: text.slice(0, 240), lesson });
    next.heard = { at: new Date().toISOString(), kind: 'value', reply: lesson };
    return next;
  }
  if (said.kind === 'money') {
    next.moneyFacts.push({
      text: text.slice(0, 200),
      amount: Math.abs(Number(said.amount) || 0),
      direction: said.direction === 'out' ? 'out' : 'in',
      every: said.every === 'month' ? 'month' : 'once',
    });
    const lesson = said.direction === 'out'
      ? `About $${Math.round(said.amount)} goes out${said.every === 'month' ? ' each month' : ''}.`
      : `About $${Math.round(said.amount)} comes in${said.every === 'month' ? ' each month' : ''}. The year pace uses that.`;
    next.lessons.push({ at: new Date().toISOString(), from: text.slice(0, 240), lesson });
    next.heard = { at: new Date().toISOString(), kind: 'money', reply: lesson };
    return next;
  }
  if (said.kind === 'note') {
    const lesson = `Noted: ${text.slice(0, 180)}`;
    next.lessons.push({ at: new Date().toISOString(), from: text.slice(0, 240), lesson });
    next.heard = { at: new Date().toISOString(), kind: 'note', reply: 'I kept that. If it names a sitting or a value, the next tally will pick it up.' };
    const titled = (parents || []).find((parent) => text.toLowerCase().includes(String(parent.commitment?.title || '').toLowerCase().slice(0, 24)));
    if (titled) applyPhrase(next, String(titled.commitment?.title || ''), 4);
    return next;
  }
  return next;
}

/**
 * @param {ReturnType<import('./now-values.js').defaultValues>} values
 * @param {string} phrase
 * @param {number} amount
 */
function applyPhrase(values, phrase, amount) {
  const clean = clipPhrase(phrase);
  if (!clean || !amount) return;
  const prior = values.boosts.find((row) => row.phrase.toLowerCase() === clean.toLowerCase());
  if (prior) prior.amount = Math.max(-20, Math.min(20, prior.amount + amount));
  else values.boosts.push({ phrase: clean, amount });
}

/**
 * @param {ReturnType<import('./now-values.js').defaultValues>} values
 * @param {string} text
 * @param {number} delta
 */
function bumpDimensions(values, text, delta) {
  for (const dimension of values.dimensions) {
    if (new RegExp(dimension.hints, 'i').test(text)) {
      dimension.weight = Math.max(1, Math.min(12, dimension.weight + delta));
    }
  }
}

/**
 * @param {string} phrase
 */
function clipPhrase(phrase) {
  return String(phrase || '').replace(/[.“”"]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
}
