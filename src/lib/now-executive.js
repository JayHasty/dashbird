/**
 * Morning executive pass. Reads the front-page lists, groups them into sittings,
 * and runs agent steps only after they are approved.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { saveExecutiveBrief } from './now-importance.js';
import { newId, normalizeHole, normalizeParent } from './now-model.js';
import { loadNowState, saveNowState, withNowLock } from './now-store.js';
import { openRouterChatJson } from './openrouter-chat-json.js';
import { listPanelProjects, listPanelTodos, setPanelTodoDone } from './vikunja-client.js';

const PKG_ROOT = path.join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

const SOURCE_LISTS = new Set([
  'today admin',
  'tomorrow',
  'clients/contractors',
  'house stuff',
  'finances',
  'ambo',
  'startup career',
]);

/**
 * @param {string} title
 */
function listKey(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/carrer/g, 'career')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {string} text
 */
function bundleKey(text, projectKey) {
  const t = String(text || '');
  if (/tax|1099|\bftb\b/i.test(t)) return 'taxes';
  if (/bank|xero|\blili\b|climate first|beneficial|maxeta|invoice/i.test(t)) return 'banks';
  if (/usaa/i.test(t)) return 'usaa';
  if (/kaiser/i.test(t)) return 'kaiser';
  if (/portfolio|linked\s?in|online persona|fb\/insta/i.test(t)) return 'career';
  if (/earring/i.test(t)) return 'earring';
  if (/business ideas/i.test(t)) return 'ideas';
  if (/oscar/i.test(t)) return 'oscar';
  if (/\brm\b|next steps document/i.test(t)) return 'rm';
  if (/western management/i.test(t)) return 'rent';
  if (/couch|riser/i.test(t)) return 'couch';
  if (/lovable/i.test(t)) return 'lovable';
  if (/susan/i.test(t)) return 'susan';
  if (/mailbox|shipment/i.test(t)) return 'mailbox';
  if (projectKey === 'ambo' || /\b(door|window template|side light|ac system|desk)\b/i.test(t)) return 'ambo';
  if (projectKey === 'house stuff') return 'house';
  return '';
}

const BUNDLES = {
  taxes: {
    priority: 4,
    type: 'errand',
    title: 'File taxes',
    attach: /tax/i,
    outcome: 'File the return before a late bill becomes a lien',
    steps: () => [
      { text: 'Pull the filing date and what a late return costs', who: 'agent' },
      { text: 'File the return and answer the 1099 notice', who: 'you' },
    ],
  },
  banks: {
    priority: 5,
    type: 'errand',
    title: 'Move the bank accounts',
    outcome: 'Close the old accounts after the new bank is open and the check has landed',
    ask: 'Which account is the one that stays open?',
    askField: 'note',
    steps: (tasks) => [
      { text: 'Search mail for bank letters, Xero, and unpaid invoices', who: 'agent' },
      ...tasks.map((task) => ({ text: task.text, who: 'you' })),
    ],
  },
  usaa: {
    priority: 2,
    type: 'errand',
    title: 'Answer the USAA claim',
    outcome: 'USAA has a reply and the claim is no longer waiting on you',
    steps: () => [
      { text: 'Search mail for the USAA claim thread', who: 'agent' },
      { text: 'Send the USAA reply', who: 'you' },
    ],
  },
  kaiser: {
    priority: 3,
    type: 'errand',
    title: 'Kaiser appointment and bill',
    outcome: 'The Kaiser appointment is booked and the bill is paid',
    ask: 'What day should the Kaiser appointment be?',
    askField: 'deadline',
    steps: () => [
      { text: 'Find the Kaiser number and what the bill is for', who: 'agent' },
      { text: 'Book the appointment and pay the bill', who: 'you' },
    ],
  },
  career: {
    priority: 1,
    type: 'errand',
    title: 'Portfolio and public profiles',
    attach: /portfolio/i,
    outcome: 'Portfolio, LinkedIn, and the public profiles are fit to show',
    steps: (tasks) => [
      { text: 'Draft the portfolio outline and a scrub list for LinkedIn, Facebook, and Instagram', who: 'agent' },
      ...tasks.map((task) => ({ text: task.text, who: 'you' })),
    ],
  },
  earring: {
    priority: 31,
    type: 'venture',
    title: 'Earring that talks to an assistant',
    thesis: 'An earring, not a headphone: it stays on, takes loud places, and speaks to an assistant.',
    stage: 'hunch',
    steps: () => [
      { text: 'Draft a one-page concept: who it is for, why it is not a headphone, and the first thing to test', who: 'agent' },
      { text: 'Decide whether this is a real venture or a note', who: 'you' },
    ],
  },
  ideas: {
    priority: 30,
    type: 'inquiry',
    title: 'Which business idea is worth a year?',
    question: 'Which business idea is worth a year?',
    steps: () => [
      { text: 'List the ideas already written down and the one assumption each depends on', who: 'agent' },
      { text: 'Pick the idea that gets the next sitting, or drop the rest', who: 'you' },
    ],
  },
  oscar: {
    priority: 9,
    type: 'errand',
    title: 'Oscar projects',
    outcome: 'Oscar has a clear next step on Africa and Makerfarm',
    steps: (tasks) => [
      { text: 'Draft a short status note for the Oscar projects', who: 'agent' },
      ...tasks.map((task) => ({ text: task.text, who: 'you' })),
    ],
  },
  rm: {
    priority: 10,
    type: 'errand',
    title: 'RM next steps',
    outcome: 'The RM next-steps document is sent',
    steps: () => [
      { text: 'Draft the RM next-steps outline from what is already known', who: 'agent' },
      { text: 'Finish and send the RM next-steps document', who: 'you' },
    ],
  },
  rent: {
    priority: 11,
    type: 'errand',
    title: 'Western Management payment',
    outcome: 'Western Management is paid',
    ask: 'When is the Western Management payment due?',
    askField: 'deadline',
    steps: () => [
      { text: 'Search mail for the Western Management amount and due date', who: 'agent' },
      { text: 'Pay Western Management', who: 'you' },
    ],
  },
  couch: {
    priority: 12,
    type: 'errand',
    title: 'Couch on risers',
    outcome: 'The couch is up on risers',
    steps: () => [{ text: 'Put the couch on risers', who: 'you' }],
  },
  lovable: {
    priority: 7,
    type: 'errand',
    title: 'Confirm Lovable is deleted',
    outcome: 'Lovable is deleted and you have seen that it is gone',
    steps: () => [{ text: 'Open Lovable and confirm the account is deleted', who: 'you' }],
  },
  susan: {
    priority: 8,
    type: 'errand',
    title: "Pick up stuff from Susan's",
    outcome: "Susan's things are picked up",
    steps: () => [{ text: "Pick up the things from Susan's", who: 'you' }],
  },
  mailbox: {
    priority: 6,
    type: 'errand',
    title: "Top off America's mailbox",
    outcome: 'The mailbox is funded and the shipment date is set',
    ask: 'What day should that shipment go out?',
    askField: 'deadline',
    steps: () => [
      { text: "Find how to top off America's mailbox and where the shipment date is set", who: 'agent' },
      { text: 'Fund the mailbox and set the shipment date', who: 'you' },
    ],
  },
  ambo: {
    priority: 20,
    type: 'errand',
    title: 'Ambo build',
    outcome: 'The van door, lights, window, desk, and AC each have a next step',
    steps: (tasks) => [
      { text: 'Draft a build order for the door, lights, window templates, desk, and AC', who: 'agent' },
      ...tasks.map((task) => ({ text: task.text, who: 'you' })),
    ],
  },
  house: {
    priority: 13,
    type: 'errand',
    title: 'House chores',
    outcome: 'The open house chores are done',
    steps: (tasks) => tasks.map((task) => ({ text: task.text, who: 'you' })),
  },
};

/**
 * @param {Array<{ id: string, text: string, projectKey: string }>} tasks
 * @param {Record<string, unknown>[]} parents
 */
export function planNowImport(tasks, parents) {
  /** @type {Map<string, Array<{ id: string, text: string, projectKey: string }>>} */
  const groups = new Map();
  /** @type {Array<{ id: string, text: string, projectKey: string }>} */
  const solos = [];
  for (const task of tasks) {
    const key = bundleKey(task.text, task.projectKey);
    if (!key || !BUNDLES[key]) {
      solos.push(task);
      continue;
    }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(task);
  }
  /** @type {Array<Record<string, unknown>>} */
  const create = [];
  /** @type {Array<{ parentId: string, taskIds: string[], steps: Array<{ text: string, who: string }>, ask?: string, askField?: string, priority: number }>} */
  const attach = [];
  /** @type {Array<{ prompt: string, field: string, title: string }>} */
  const questions = [];

  for (const [key, rows] of groups) {
    const spec = BUNDLES[key];
    const host = spec.attach
      ? (parents || []).find((parent) => spec.attach.test(`${parent.outcome || ''} ${parent.commitment?.title || ''} ${parent.thesis || ''}`))
      : null;
    const steps = spec.steps(rows);
    if (host) {
      attach.push({
        parentId: String(host.id),
        taskIds: rows.map((row) => row.id),
        steps,
        ask: spec.ask || '',
        askField: spec.askField || 'note',
        priority: spec.priority,
      });
    } else {
      create.push(parentFromSpec(spec, rows, steps));
      if (spec.ask) questions.push({ prompt: spec.ask, field: spec.askField || 'note', title: spec.title });
    }
  }

  for (const task of solos) {
    create.push(parentFromSpec({
      priority: task.projectKey === 'today admin' ? 15 : 40,
      type: 'errand',
      title: task.text.slice(0, 80),
      outcome: task.text,
      steps: () => {
        const agent = /\b(look up|find|draft|search|check)\b/i.test(task.text);
        return agent
          ? [{ text: task.text, who: 'agent' }]
          : [
            { text: `Look up what “${task.text.slice(0, 80)}” needs`, who: 'agent' },
            { text: task.text, who: 'you' },
          ];
      },
    }, [task], null));
  }

  const lead = create.find((row) => row.priority === 1) || create[0];
  const brief = lead
    ? `${lead.commitment?.title || 'The next sitting'} is the one to line up after anything you already pinned. I grouped the front-page lists and I am waiting on approval before I draft or search.`
    : 'The front-page lists are already on the board. I am waiting on approval before I draft or search.';
  return { create, attach, questions, brief };
}

/**
 * @param {Record<string, unknown>} spec
 * @param {Array<{ id: string, text: string }>} tasks
 * @param {Array<{ text: string, who: string }> | null} steps
 */
function parentFromSpec(spec, tasks, steps) {
  const list = (steps || spec.steps(tasks)).map((step) => ({
    text: step.text,
    who: step.who === 'agent' ? 'agent' : 'you',
    approval: step.who === 'agent' ? 'waiting' : '',
    done: false,
  }));
  /** @type {Record<string, unknown>} */
  const raw = {
    id: newId(),
    type: spec.type || 'errand',
    status: 'open',
    priority: spec.priority,
    sourceTaskIds: tasks.map((task) => task.id),
    vikunjaTaskId: tasks[0]?.id || '',
    commitment: {
      title: spec.title,
      owner: 'you',
      state: 'nominated',
      mode: spec.type === 'inquiry' ? 'research' : 'do',
      durationMin: 45,
    },
    outcome: spec.outcome || spec.title,
    thesis: spec.thesis || '',
    question: spec.question || spec.title,
    stage: spec.stage || 'hunch',
    sittingBudget: 2,
    checklist: !spec.type || spec.type === 'errand' ? list : [],
    steps: spec.type && spec.type !== 'errand' ? list : [],
  };
  return normalizeParent(raw);
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
async function loadSourceTasks(env) {
  const projects = await listPanelProjects(env);
  const wanted = projects.filter((project) => SOURCE_LISTS.has(listKey(project.title)));
  /** @type {Array<{ id: string, text: string, projectKey: string, projectId: number }>} */
  const tasks = [];
  for (const project of wanted) {
    const rows = await listPanelTodos(env, { projectId: project.id });
    for (const row of rows) {
      if (row.done) continue;
      const text = String(row.text || '').trim();
      if (!text) continue;
      tasks.push({
        id: String(row.id),
        text,
        projectKey: listKey(project.title),
        projectId: project.id,
      });
    }
  }
  return tasks;
}

/**
 * @param {Record<string, unknown>} state
 */
function knownTaskIds(state) {
  const ids = new Set();
  for (const parent of state.parents || []) {
    for (const id of parent.sourceTaskIds || []) ids.add(String(id));
  }
  return ids;
}

function mergeSameTitles(state) {
  /** @type {Map<string, Record<string, unknown>>} */
  const seen = new Map();
  /** @type {Record<string, unknown>[]} */
  const keep = [];
  for (const parent of state.parents) {
    const title = String(parent.commitment?.title || '').trim().toLowerCase();
    const prev = title ? seen.get(title) : null;
    if (!prev) {
      if (title) seen.set(title, parent);
      keep.push(parent);
      continue;
    }
    const ids = new Set([...(prev.sourceTaskIds || []), ...(parent.sourceTaskIds || [])]);
    prev.sourceTaskIds = [...ids];
    const incoming = parent.type === 'errand' ? parent.checklist : parent.steps;
    mergeSteps(prev, Array.isArray(incoming) ? incoming : []);
  }
  state.parents = keep;
}

/**
 * @param {Record<string, unknown>} parent
 * @param {Array<{ text: string, who: string }>} steps
 */
function mergeSteps(parent, steps) {
  const key = parent.type === 'errand' ? 'checklist' : 'steps';
  const list = Array.isArray(parent[key]) ? parent[key] : [];
  for (const step of steps) {
    const text = String(step.text || '').trim();
    if (!text) continue;
    if (list.some((row) => String(row.text || '').toLowerCase() === text.toLowerCase())) continue;
    list.push({
      id: newId(),
      text,
      who: step.who === 'agent' ? 'agent' : 'you',
      approval: step.who === 'agent' ? 'waiting' : '',
      done: false,
      result: '',
      source: null,
    });
  }
  parent[key] = list;
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {{ parentId?: string, stepId?: string }} [only]
 */
export async function runApprovedSteps(env = process.env, only = {}) {
  return withNowLock(async () => {
    const state = await loadNowState(env);
    let changed = 0;
    for (const parent of state.parents) {
      if (only.parentId && parent.id !== only.parentId) continue;
      const key = parent.type === 'errand' ? 'checklist' : 'steps';
      const list = Array.isArray(parent[key]) ? parent[key] : [];
      for (const step of list) {
        if (only.stepId && step.id !== only.stepId) continue;
        if (step.who !== 'agent' || step.approval !== 'approved' || step.done) continue;
        const result = await produceStepResult(step, parent, env);
        if (!result.ok) {
          step.result = result.text.slice(0, 800);
          changed += 1;
          continue;
        }
        step.result = result.text.slice(0, 800);
        step.done = true;
        step.approval = 'done';
        changed += 1;
      }
    }
    if (changed) await saveNowState(state, env);
    return changed;
  });
}

/**
 * @param {Record<string, unknown>} step
 * @param {Record<string, unknown>} parent
 * @param {NodeJS.ProcessEnv} env
 */
async function produceStepResult(step, parent, env) {
  const text = String(step.text || '');
  if (/\b(mail|email|invoice|usaa|bank|xero|western management)\b/i.test(text)) {
    const query = mailQuery(text, parent);
    const { searchNowMail } = await import('./now-ingest.js');
    const hits = await searchNowMail(query, env);
    if (hits.length) {
      return { ok: true, text: hits.slice(0, 3).map((hit) => `${hit.subject || 'Mail'}: ${hit.snippet}`).join(' ') };
    }
    return { ok: true, text: 'I searched mail and did not find a matching thread.' };
  }
  const model = await openRouterChatJson(
    env,
    [
      {
        role: 'system',
        content:
          'You are the executive assistant. Do the one approved step. Reply with JSON {"result":"..."}. Four to eight sentences, concrete, no invented dates or dollar amounts. If you cannot know a fact, say what is missing.',
      },
      {
        role: 'user',
        content: JSON.stringify({
          step: text,
          title: parent.commitment?.title || parent.outcome || parent.thesis || parent.question,
          context: parent.outcome || parent.thesis || parent.question || '',
        }),
      },
    ],
    { xTitle: 'dashbird-now', maxTokens: 700, timeoutMs: 45_000 },
  );
  const result = String(model.parsed?.result || '').trim();
  if (model.ok && result) return { ok: true, text: result };
  const code = model.error || 'empty_completion';
  console.warn(`[now-executive] step model failed (${code})`);
  return { ok: false, text: `The free model did not finish this step (${code}). It will stay here so you can run it again.` };
}

/**
 * @param {string} text
 * @param {Record<string, unknown>} parent
 */
function mailQuery(text, parent) {
  if (/usaa/i.test(text) || /usaa/i.test(String(parent.outcome || ''))) return 'USAA claim newer_than:18m';
  if (/western/i.test(text)) return '"Western Management" newer_than:18m';
  if (/bank|xero|invoice/i.test(text)) return 'bank OR Xero OR invoice newer_than:12m';
  return String(text).slice(0, 80);
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function runNowExecutive(env = process.env) {
  const tasks = await loadSourceTasks(env);
  /** @type {{ created: number, attached: number, archived: number, approved: number, brief: string, model: string }} */
  const summary = { created: 0, attached: 0, archived: 0, approved: 0, brief: '', model: 'rules' };

  await withNowLock(async () => {
    const state = await loadNowState(env);
    const known = knownTaskIds(state);
    const fresh = tasks.filter((task) => !known.has(task.id));
    const plan = planNowImport(fresh, state.parents);
    const modelPlan = fresh.length ? await planWithModel(fresh, state.parents, env) : null;
    const used = modelPlan || plan;
    summary.model = modelPlan ? 'model' : (fresh.length ? 'rules-after-model-failure' : 'rules');
    summary.brief = used.brief || plan.brief;

    for (const raw of used.create || []) {
      const parent = normalizeParent(raw);
      if (!parent) continue;
      state.parents.push(parent);
      summary.created += 1;
      const ask = (used.questions || []).find((q) => q.title && String(parent.commitment?.title || '') === q.title);
      if (ask) {
        state.holes.push(normalizeHole({
          prompt: ask.prompt,
          fills: { record: 'parent', field: ask.field || 'note', parentId: parent.id },
        }));
      }
    }
    for (const row of used.attach || []) {
      const parent = state.parents.find((item) => item.id === row.parentId);
      if (!parent) continue;
      const ids = new Set(parent.sourceTaskIds || []);
      for (const id of row.taskIds || []) ids.add(String(id));
      parent.sourceTaskIds = [...ids];
      if (row.priority != null) parent.priority = row.priority;
      mergeSteps(parent, row.steps || []);
      summary.attached += 1;
      if (row.ask && !state.holes.some((hole) => hole.open && hole.fills?.parentId === parent.id && hole.prompt === row.ask)) {
        state.holes.push(normalizeHole({
          prompt: row.ask,
          fills: { record: 'parent', field: row.askField || 'note', parentId: parent.id },
        }));
      }
    }
    state.parents.sort((a, b) => (Number(a.priority) || 50) - (Number(b.priority) || 50));
    mergeSameTitles(state);
    await saveNowState(state, env);
  });

  for (const task of tasks) {
    try {
      await setPanelTodoDone(task.id, true, env);
      summary.archived += 1;
    } catch (e) {
      console.warn('[now-executive] archive failed', task.id, String(e?.message || e).slice(0, 140));
    }
  }

  summary.approved = await runApprovedSteps(env);
  if (summary.brief && (summary.created || summary.attached)) {
    try {
      await saveExecutiveBrief(summary.brief, env);
    } catch (e) {
      console.warn('[now-executive] brief skipped', String(e?.message || e).slice(0, 140));
    }
  }
  await saveExecutiveLog({ ...summary, at: new Date().toISOString() }, env);
  console.log(
    `[now-executive] created=${summary.created} attached=${summary.attached} archived=${summary.archived} approved=${summary.approved} via=${summary.model}`,
  );
  return summary;
}

/**
 * @param {Array<{ id: string, text: string, projectKey: string }>} tasks
 * @param {Record<string, unknown>[]} parents
 * @param {NodeJS.ProcessEnv} env
 */
async function planWithModel(tasks, parents, env) {
  const model = await openRouterChatJson(
    env,
    [
      {
        role: 'system',
        content:
          'You are the executive assistant deciding what one person should work on. Reply with JSON only: {"brief":"one sentence","groups":[{"title":"","type":"errand|venture|inquiry","outcome":"","thesis":"","question":"","priority":1,"attachToTitle":"","sourceTaskIds":["1"],"steps":[{"text":"","who":"agent|you"}],"ask":"","askField":"deadline|note"}]}. Cover every source id exactly once. Group duplicates. who "agent" only for mail search, public lookup, or a draft. Payments, calls, pickups, installs, and deleting accounts are who "you". Do not invent dates or dollar amounts. priority 1 is the most important sitting. attachToTitle only when an existing sitting is the same work.',
      },
      {
        role: 'user',
        content: JSON.stringify({
          tasks: tasks.map((task) => ({ id: task.id, list: task.projectKey, text: task.text })),
          sittings: (parents || []).slice(0, 30).map((parent) => ({
            title: parent.commitment?.title || parent.outcome || parent.thesis || parent.question,
          })),
        }),
      },
    ],
    { xTitle: 'dashbird-now', maxTokens: 2500, timeoutMs: 50_000 },
  );
  if (!model.ok || !model.parsed) {
    console.warn(`[now-executive] plan model failed (${model.error || 'plan_failed'}); using the backup grouping`);
    return null;
  }
  const built = modelPlanToImport(model.parsed, tasks, parents);
  return built;
}

/**
 * @param {Record<string, unknown>} parsed
 * @param {Array<{ id: string, text: string }>} tasks
 * @param {Record<string, unknown>[]} parents
 */
function modelPlanToImport(parsed, tasks, parents) {
  const allowed = new Set(tasks.map((task) => task.id));
  const seen = new Set();
  const groups = Array.isArray(parsed.groups) ? parsed.groups : [];
  /** @type {Array<Record<string, unknown>>} */
  const create = [];
  /** @type {Array<Record<string, unknown>>} */
  const attach = [];
  /** @type {Array<{ prompt: string, field: string, title: string }>} */
  const questions = [];
  for (const group of groups) {
    const ids = (Array.isArray(group.sourceTaskIds) ? group.sourceTaskIds : [])
      .map((id) => String(id || '').trim())
      .filter((id) => allowed.has(id) && !seen.has(id));
    if (!ids.length) continue;
    for (const id of ids) seen.add(id);
    const rows = tasks.filter((task) => ids.includes(task.id));
    const steps = (Array.isArray(group.steps) ? group.steps : [])
      .map((step) => ({
        text: String(step?.text || '').replace(/\s+/g, ' ').trim().slice(0, 200),
        who: step?.who === 'agent' ? 'agent' : 'you',
      }))
      .filter((step) => step.text)
      .slice(0, 8);
    if (!steps.length) continue;
    const title = String(group.title || rows[0].text).replace(/\s+/g, ' ').trim().slice(0, 80);
    const type = ['errand', 'venture', 'inquiry'].includes(group.type) ? group.type : 'errand';
    const attachTo = String(group.attachToTitle || '').trim().toLowerCase();
    const host = attachTo
      ? (parents || []).find((parent) => String(parent.commitment?.title || parent.outcome || '').toLowerCase().includes(attachTo))
      : null;
    const priority = Number(group.priority);
    if (host) {
      attach.push({
        parentId: host.id,
        taskIds: ids,
        steps,
        ask: String(group.ask || '').slice(0, 200),
        askField: group.askField === 'deadline' ? 'deadline' : 'note',
        priority: Number.isFinite(priority) ? priority : 40,
      });
    } else {
      const spec = {
        priority: Number.isFinite(priority) ? priority : 40,
        type,
        title,
        outcome: String(group.outcome || title).slice(0, 240),
        thesis: String(group.thesis || title).slice(0, 240),
        question: String(group.question || title).slice(0, 240),
        ask: String(group.ask || '').slice(0, 200),
        askField: group.askField === 'deadline' ? 'deadline' : 'note',
        steps: () => steps,
      };
      create.push(parentFromSpec(spec, rows, steps));
      if (spec.ask) questions.push({ prompt: spec.ask, field: spec.askField, title });
    }
  }
  if (seen.size !== allowed.size) return null;
  return {
    create,
    attach,
    questions,
    brief: String(parsed.brief || '').replace(/\s+/g, ' ').trim().slice(0, 400),
  };
}

function executiveLogPath(env = process.env) {
  const override = String(env.NOW_EXECUTIVE_PATH || '').trim();
  if (override) return path.isAbsolute(override) ? override : path.join(PKG_ROOT, override);
  return path.join(PKG_ROOT, 'data/now-executive.json');
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function loadExecutiveLog(env = process.env) {
  try {
    const raw = JSON.parse(await readFile(executiveLogPath(env), 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return {};
    throw e;
  }
}

/**
 * @param {Record<string, unknown>} patch
 * @param {NodeJS.ProcessEnv} [env]
 */
async function saveExecutiveLog(patch, env = process.env) {
  const prev = await loadExecutiveLog(env);
  const next = { ...prev, ...patch, migratedAt: prev.migratedAt || patch.at };
  const filePath = executiveLogPath(env);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export async function touchExecutiveDaily(ymd, env = process.env) {
  const prev = await loadExecutiveLog(env);
  const filePath = executiveLogPath(env);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify({ ...prev, lastDaily: ymd }, null, 2), 'utf8');
}
