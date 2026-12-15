/**
 * Now tab API. Inbox sort is the only route here that spends model credits.
 * Ranking reads the goal file. Signal logging does not open it for writing.
 */
import { Router } from 'express';
import express from 'express';
import { loadNowGoals, saveNowGoals } from '../lib/now-goals-store.js';
import { applyNowImportance, ensureDecisionTree, ensureNowImportance } from '../lib/now-importance.js';
import { refreshHoles, searchNowMail, sortInboxItem } from '../lib/now-ingest.js';
import { applyHoleAnswer, ensureParentSteps, foldCallRequest, newId, normalizeHole, normalizeIdea, normalizeParent, removeMatchingSittings } from '../lib/now-model.js';
import { rankNow, signalTrend } from '../lib/now-rank.js';
import { applyPlaceCatalog, buildContext, parentFits, rankTagged } from '../lib/now-place.js';
import { resolveDashboardWeatherLatLon } from '../lib/hero-weather-location.js';
import { readFile } from 'node:fs/promises';
import { runApprovedSteps } from '../lib/now-executive.js';
import { DECISION_TREE, classifySay, learnFromSay, projectIncome, scoreBoard } from '../lib/now-score.js';
import { appendNowSignal, loadNowSignals } from '../lib/now-signals-store.js';
import { loadNowState, saveNowState, withNowLock } from '../lib/now-store.js';
import { loadNowValues, saveNowValues } from '../lib/now-values.js';

const router = Router();
router.use(express.json({ limit: '256kb' }));

/**
 * @param {import('express').Response} res
 * @param {unknown} body
 */
function send(res, body) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(body);
}

const sessionContext = { device: 'computer', ambo: false };

/**
 * @param {import('express').Request} [req]
 */
function takeSession(req) {
  const device = String(req?.query?.device || '');
  if (device === 'phone' || device === 'computer') sessionContext.device = device;
  const ambo = String(req?.query?.ambo || '');
  if (ambo === '1' || ambo === '0') sessionContext.ambo = ambo === '1';
}

async function currentPlace() {
  try {
    const raw = JSON.parse(await readFile(new URL('../../data/device-place.json', import.meta.url), 'utf8'));
    const savedAt = Number(raw?.savedAt) || 0;
    if (!savedAt || Date.now() - savedAt > 12 * 60 * 60 * 1000) return null;
    return raw;
  } catch {
    return null;
  }
}

async function snapshot() {
  await ensureDecisionTree();
  const state = await loadNowState();
  const goalsFile = await loadNowGoals();
  const signals = await loadNowSignals();
  const importance = await ensureNowImportance(goalsFile.goals);
  const goals = applyNowImportance(goalsFile.goals, importance);
  const values = await loadNowValues();
  const now = new Date();
  const board = scoreBoard(state.parents, goals, values, now);
  await rememberScoreQuestion(board.ask, state);
  const fresh = board.ask ? await loadNowState() : state;
  const home = await resolveDashboardWeatherLatLon();
  const place = await currentPlace();
  const context = buildContext({ home, place, device: sessionContext.device, ambo: sessionContext.ambo });
  const visible = (fresh.parents || []).filter((parent) => parentFits(parent, context));
  const rank = context.ambo
    ? rankTagged(visible)
    : rankNow({
      parents: visible,
      goals,
      signals: signals.entries,
      pin: fresh.pin,
      now,
      policy: importance.policy,
      tallies: board.tallies,
    });
  /** @type {Record<string, string>} */
  const trends = {};
  for (const goal of goals) {
    if (goal.kind === 'aim') trends[goal.id] = signalTrend(goal, signals.entries, now);
  }
  const finance = projectIncome(board, goals, signals.entries, values, now);
  const moneyFloor = Number(fresh.moneyFloor) || 150000;
  const nudge = !context.ambo && Number(finance.pace) < moneyFloor
    ? `The year is short of $${moneyFloor.toLocaleString('en-US')}. The idea incubator is the place for that.`
    : '';
  return {
    ok: true,
    parents: fresh.parents,
    inbox: fresh.inbox,
    holes: fresh.holes,
    pin: fresh.pin,
    goals,
    signals: signals.entries,
    trends,
    rank,
    finance,
    context,
    incubator: fresh.incubator || [],
    moneyFloor,
    nudge,
    tree: DECISION_TREE,
    values: {
      dimensions: values.dimensions.map((row) => ({ id: row.id, label: row.label, weight: row.weight })),
      lessons: values.lessons.slice(-6),
      heard: values.heard,
    },
    importance: {
      file: 'data/now-importance.md',
      policy: importance.policy,
      notes: importance.notes,
    },
  };
}

/**
 * @param {{ prompt?: string, field?: string, parentId?: string } | null} ask
 * @param {{ holes?: Array<{ prompt?: string, open?: boolean, fills?: { parentId?: string } }> }} state
 */
async function rememberScoreQuestion(ask, state) {
  if (!ask?.prompt) return;
  const holes = state.holes || [];
  const dup = holes.some((hole) => hole.prompt === ask.prompt || (hole.open && hole.fills?.parentId === ask.parentId));
  if (dup) return;
  await withNowLock(async () => {
    const live = await loadNowState();
    if (live.holes.some((hole) => hole.prompt === ask.prompt)) return;
    live.holes.push(normalizeHole({
      prompt: ask.prompt,
      fills: { record: 'parent', field: ask.field || 'note', parentId: ask.parentId },
    }));
    await saveNowState(live);
  });
}

router.post('/approve', async (req, res) => {
  try {
    const parentId = String(req.body?.parentId || '').trim();
    const stepId = String(req.body?.stepId || '').trim();
    const found = await withNowLock(async () => {
      const state = await loadNowState();
      const parent = state.parents.find((row) => row.id === parentId);
      const list = parent?.type === 'errand' ? parent.checklist : parent?.steps;
      const step = Array.isArray(list) ? list.find((row) => row.id === stepId) : null;
      if (!parent || !step || step.who !== 'agent') return false;
      step.approval = 'approved';
      await saveNowState(state);
      return true;
    });
    if (!found) {
      res.status(404).json({ ok: false, error: 'step_not_found' });
      return;
    }
    await runApprovedSteps(process.env, { parentId, stepId });
    send(res, await snapshot());
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

async function refreshMail() {
  await withNowLock(async () => {
    const state = await loadNowState();
    const due = (state.parents || []).filter((parent) => {
      if (!parent.mailCheck) return false;
      const at = Date.parse(String(parent.mailCheckedAt || ''));
      return !Number.isFinite(at) || Date.now() - at > 6 * 60 * 60 * 1000;
    }).slice(0, 4);
    if (!due.length) return;
    for (const parent of due) {
      const hits = await searchNowMail(String(parent.mailQuery || parent.commitment?.title || ''), process.env);
      parent.mailCheckedAt = new Date().toISOString();
      parent.mailStatus = hits.length
        ? `Mail: ${hits[0].subject}. ${hits[0].snippet}`
        : 'No matching mail in the latest search.';
      const list = parent.type === 'errand' ? parent.checklist : parent.steps;
      const step = Array.isArray(list)
        ? list.find((row) => row.who === 'agent' && /mail/i.test(String(row.text || '')) && !row.result)
        : null;
      if (step && hits.length) step.result = parent.mailStatus;
    }
    await saveNowState(state);
  });
}

router.get('/', async (req, res) => {
  try {
    takeSession(req);
    await withNowLock(async () => {
      const state = await loadNowState();
      let changed = false;
      if (!state.placeApplied) {
        applyPlaceCatalog(state);
        changed = true;
      }
      for (const parent of state.parents) {
        if (ensureParentSteps(parent)) changed = true;
      }
      for (const item of state.inbox) {
        if (item.draft && ensureParentSteps(item.draft)) changed = true;
      }
      if (changed) await saveNowState(state);
    });
    send(res, await snapshot());
    void refreshMail().catch((e) => {
      console.warn('[now] mail status skipped', String(e?.message || e).slice(0, 160));
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

router.put('/', async (req, res) => {
  try {
    await withNowLock(async () => {
      const state = await loadNowState();
      if (Array.isArray(req.body?.parents)) {
        state.parents = req.body.parents
          .map((row) => normalizeParent(row))
          .filter(Boolean)
          .map((row) => foldCallRequest(row));
      }
      if (Array.isArray(req.body?.incubator)) {
        state.incubator = req.body.incubator.map((row) => normalizeIdea(row)).filter(Boolean);
      }
      if (req.body?.pin === null) state.pin = null;
      else if (req.body?.pin && typeof req.body.pin === 'object') {
        const commitmentId = String(req.body.pin.commitmentId || '').trim();
        state.pin = commitmentId ? { commitmentId, setAt: new Date().toISOString() } : null;
      }
      const goalsFile = await loadNowGoals();
      refreshHoles(state, goalsFile.goals);
      await saveNowState(state);
    });
    send(res, await snapshot());
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

router.post('/say', async (req, res) => {
  try {
    const text = String(req.body?.text || req.body?.note || '').trim();
    if (!text) {
      res.status(400).json({ ok: false, error: 'note_required' });
      return;
    }
    const state = await loadNowState();
    const open = openQuestion(state);
    const said = classifySay(text, open);
    if (said.kind === 'drop') {
      const reply = await withNowLock(async () => {
        const live = await loadNowState();
        const result = removeMatchingSittings(live, said.target, focusTitle(live, open));
        await saveNowState(live);
        return result.reply;
      });
      await noteDrop(reply);
      send(res, await snapshot());
      return;
    }
    if (said.kind === 'task') {
      const item = await withNowLock(async () => {
        const live = await loadNowState();
        const created = {
          id: newId(),
          note: text.slice(0, 2000),
          status: 'sorting',
          error: '',
          draft: null,
          proposedGoal: null,
          goalReason: '',
          questions: [],
          found: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        live.inbox.unshift(created);
        await saveNowState(live);
        return created;
      });
      send(res, await snapshot());
      void withNowLock(() => sortInboxItem(item.id)).catch((e) => {
        console.warn('[now] sort failed', String(e?.message || e).slice(0, 160));
      });
      return;
    }
    if (said.kind === 'answer' && open) {
      await withNowLock(async () => {
        const live = await loadNowState();
        if (open.where === 'inbox') {
          const item = live.inbox.find((row) => row.id === open.item.id);
          const question = item?.questions?.find((row) => row.id === open.question.id);
          if (item && question) {
            applyHoleAnswer(question, text, { parent: item.draft, goal: item.proposedGoal });
            item.status = 'sorting';
            item.updatedAt = new Date().toISOString();
            await saveNowState(live);
          }
        } else if (open.hole) {
          const hole = live.holes.find((row) => row.id === open.hole.id);
          const parent = live.parents.find((row) => row.id === hole?.fills?.parentId) || null;
          if (hole) {
            applyHoleAnswer(hole, text, { parent, goal: null });
            live.holes = live.holes.filter((row) => row.open);
            await saveNowState(live);
          }
        }
      });
      if (open.where === 'inbox') {
        void withNowLock(() => sortInboxItem(open.item.id)).catch(() => {});
      }
    }
    const aside = classifySay(text, said.kind === 'answer' ? null : open);
    const learned = said.kind === 'answer' ? aside : said;
    if (['rank', 'value', 'money'].includes(learned.kind) || (said.kind === 'note' && learned.kind === 'note')) {
      await applyLearning(learned, state.parents);
    }
    send(res, await snapshot());
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

/**
 * @param {{ holes?: Array<Record<string, unknown>>, inbox?: Array<Record<string, unknown>> }} state
 */
/**
 * @param {string} reply
 */
async function noteDrop(reply) {
  const values = await loadNowValues();
  values.heard = { at: new Date().toISOString(), kind: 'drop', reply: String(reply || '').slice(0, 300) };
  await saveNowValues(values);
}

/**
 * @param {{ parents?: Array<Record<string, unknown>>, inbox?: Array<Record<string, unknown>> }} state
 * @param {{ item?: Record<string, unknown>, hole?: Record<string, unknown> } | null} open
 */
function focusTitle(state, open) {
  if (open?.item) return String(open.item.draft?.commitment?.title || open.item.note || '');
  if (open?.hole) {
    const parent = (state.parents || []).find((row) => row.id === open.hole.fills?.parentId);
    return String(parent?.commitment?.title || parent?.outcome || '');
  }
  return '';
}

function openQuestion(state) {
  for (const item of state.inbox || []) {
    const question = (item.questions || []).find((row) => row.open);
    if (question) return { where: 'inbox', item, question, prompt: question.prompt };
  }
  const hole = (state.holes || []).find((row) => row.open);
  if (hole) return { where: 'hole', hole, prompt: hole.prompt };
  return null;
}

/**
 * @param {ReturnType<typeof classifySay>} said
 * @param {Record<string, unknown>[]} parents
 */
async function applyLearning(said, parents) {
  if (!said || said.kind === 'empty' || said.kind === 'task' || said.kind === 'answer') return;
  const values = learnFromSay(await loadNowValues(), said, parents);
  await saveNowValues(values);
  if (said.kind === 'money' && said.direction !== 'out' && said.every !== 'month') {
    const goalsFile = await loadNowGoals();
    const aim = goalsFile.goals.find((goal) => goal.kind === 'aim' && /money|income|dollar|earn/i.test(`${goal.statement} ${goal.signal?.label || ''}`));
    if (aim) {
      await appendNowSignal(aim.id, said.amount);
    }
  }
}

router.post('/inbox', async (req, res) => {
  try {
    const note = String(req.body?.note || '').trim();
    if (!note) {
      res.status(400).json({ ok: false, error: 'note_required' });
      return;
    }
    const item = await withNowLock(async () => {
      const state = await loadNowState();
      const created = {
        id: newId(),
        note: note.slice(0, 2000),
        status: 'sorting',
        error: '',
        draft: null,
        proposedGoal: null,
        goalReason: '',
        questions: [],
        found: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      state.inbox.unshift(created);
      await saveNowState(state);
      return created;
    });
    send(res, await snapshot());
    void withNowLock(() => sortInboxItem(item.id)).catch((e) => {
      console.warn('[now] sort failed', String(e?.message || e).slice(0, 160));
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

router.post('/inbox/:id/answer', async (req, res) => {
  try {
    const id = String(req.params.id || '');
    const questionId = String(req.body?.questionId || '');
    const answer = String(req.body?.answer || '');
    const said = classifySay(answer, null);
    if (said.kind === 'drop') {
      const peek = await loadNowState();
      const item = peek.inbox.find((row) => row.id === id);
      const reply = await withNowLock(async () => {
        const live = await loadNowState();
        const result = removeMatchingSittings(live, said.target, item?.draft?.commitment?.title || item?.note || '');
        await saveNowState(live);
        return result.reply;
      });
      await noteDrop(reply);
      send(res, await snapshot());
      return;
    }
    const found = await withNowLock(async () => {
      const state = await loadNowState();
      const item = state.inbox.find((row) => row.id === id);
      if (!item) return null;
      const question = item.questions.find((q) => q.id === questionId);
      if (!question) return false;
      if (!item.proposedGoal && question.fills.record === 'goal') {
        item.proposedGoal = {
          id: newId(),
          kind: question.fills.goalKind === 'floor' ? 'floor' : 'aim',
          statement: item.note,
          warnDays: 7,
          weight: 1,
        };
      }
      applyHoleAnswer(question, answer, { parent: item.draft, goal: item.proposedGoal });
      item.status = 'sorting';
      item.updatedAt = new Date().toISOString();
      await saveNowState(state);
      return true;
    });
    if (found == null) {
      res.status(404).json({ ok: false, error: 'not_found' });
      return;
    }
    if (found === false) {
      res.status(404).json({ ok: false, error: 'question_not_found' });
      return;
    }
    send(res, await snapshot());
    void withNowLock(() => sortInboxItem(id)).catch((e) => {
      console.warn('[now] re-sort failed', String(e?.message || e).slice(0, 160));
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

router.post('/inbox/:id/accept', async (req, res) => {
  try {
    const id = String(req.params.id || '');
    const result = await withNowLock(async () => {
      const state = await loadNowState();
      const item = state.inbox.find((row) => row.id === id);
      if (!item) return { error: 'not_found', status: 404 };
      if (item.questions.some((q) => q.open)) return { error: 'questions_open', status: 409 };
      const goalsFile = await loadNowGoals();
      let goalId = '';
      if (item.proposedGoal?.statement) {
        const existing = goalsFile.goals.find((g) => g.id === item.proposedGoal.id);
        if (existing) {
          const statement = existing.statement;
          existing.due = item.proposedGoal.due || existing.due;
          existing.stake = item.proposedGoal.stake || existing.stake;
          existing.target = item.proposedGoal.target || existing.target;
          existing.signal = item.proposedGoal.signal || existing.signal;
          existing.statement = statement;
          goalId = existing.id;
        } else {
          goalsFile.goals.push(item.proposedGoal);
          goalId = item.proposedGoal.id;
        }
        await saveNowGoals(goalsFile);
      }
      if (item.draft) {
        if (goalId) item.draft.goalId = item.draft.goalId || goalId;
        const hostId = item.draft.attachToParentId;
        const host = hostId ? state.parents.find((p) => p.id === hostId) : null;
        if (host) {
          host.commitment = item.draft.commitment;
          host.goalId = host.goalId || item.draft.goalId;
          const extra = item.draft.type === 'errand' ? item.draft.checklist : item.draft.steps;
          host.steps = [...(host.steps || []), ...(extra || [])].slice(0, 24);
        } else {
          const parent = normalizeParent(item.draft);
          if (parent) state.parents.unshift(parent);
        }
      }
      state.inbox = state.inbox.filter((row) => row.id !== id);
      refreshHoles(state, (await loadNowGoals()).goals);
      await saveNowState(state);
      return { error: '', status: 200 };
    });
    if (result.error) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    send(res, await snapshot());
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

router.delete('/inbox/:id', async (req, res) => {
  try {
    const id = String(req.params.id || '');
    await withNowLock(async () => {
      const state = await loadNowState();
      state.inbox = state.inbox.filter((row) => row.id !== id);
      await saveNowState(state);
    });
    send(res, await snapshot());
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

router.post('/holes/:id/answer', async (req, res) => {
  try {
    const id = String(req.params.id || '');
    const answer = String(req.body?.answer || '');
    const saidDrop = classifySay(answer, null);
    if (saidDrop.kind === 'drop') {
      const peek = await loadNowState();
      const hole = peek.holes.find((row) => row.id === id);
      const parent = peek.parents.find((row) => row.id === hole?.fills?.parentId);
      const reply = await withNowLock(async () => {
        const live = await loadNowState();
        const result = removeMatchingSittings(live, saidDrop.target, parent?.commitment?.title || parent?.outcome || '');
        await saveNowState(live);
        return result.reply;
      });
      await noteDrop(reply);
      send(res, await snapshot());
      return;
    }
    const found = await withNowLock(async () => {
      const state = await loadNowState();
      const hole = state.holes.find((row) => row.id === id);
      if (!hole) return false;
      const parent = state.parents.find((p) => p.id === hole.fills.parentId) || null;
      const goalsFile = await loadNowGoals();
      const goal = goalsFile.goals.find((g) => g.id === hole.fills.goalId) || null;
      applyHoleAnswer(hole, answer, { parent, goal });
      if (goal && hole.fills.record === 'goal') await saveNowGoals(goalsFile);
      state.holes = state.holes.filter((row) => row.open);
      const goalsAgain = await loadNowGoals();
      refreshHoles(state, goalsAgain.goals);
      await saveNowState(state);
      return true;
    });
    if (!found) {
      res.status(404).json({ ok: false, error: 'not_found' });
      return;
    }
    const said = classifySay(answer, null);
    if (['rank', 'value', 'money'].includes(said.kind)) {
      const state = await loadNowState();
      await applyLearning(said, state.parents);
    }
    send(res, await snapshot());
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

router.post('/start', async (req, res) => {
  try {
    const parentId = String(req.body?.parentId || '');
    await withNowLock(async () => {
      const state = await loadNowState();
      for (const parent of state.parents) {
        const commitment = parent.commitment;
        if (!commitment || commitment.state === 'done') continue;
        if (parent.id === parentId) commitment.state = 'active';
        else if (commitment.state === 'active' || commitment.state === 'nominated' || commitment.state === 'needs-review') {
          if (commitment.owner === 'you' || commitment.owner === 'agent-then-you') commitment.state = 'paused';
        }
      }
      await saveNowState(state);
    });
    send(res, await snapshot());
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

router.post('/pin', async (req, res) => {
  try {
    const commitmentId = String(req.body?.commitmentId || '').trim();
    await withNowLock(async () => {
      const state = await loadNowState();
      state.pin = commitmentId ? { commitmentId, setAt: new Date().toISOString() } : null;
      await saveNowState(state);
    });
    send(res, await snapshot());
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

router.post('/finish', async (req, res) => {
  try {
    const parentId = String(req.body?.parentId || '');
    await withNowLock(async () => {
      const state = await loadNowState();
      const parent = state.parents.find((p) => p.id === parentId);
      if (parent?.commitment) {
        if (state.pin?.commitmentId === parent.commitment.id) state.pin = null;
        parent.commitment.state = 'done';
        if (parent.type === 'inquiry') parent.sittingsUsed = Math.min(9, (parent.sittingsUsed || 0) + 1);
      }
      await saveNowState(state);
    });
    send(res, await snapshot());
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

router.post('/review', async (req, res) => {
  try {
    const parentId = String(req.body?.parentId || '');
    await withNowLock(async () => {
      const state = await loadNowState();
      const parent = state.parents.find((p) => p.id === parentId);
      if (parent?.commitment?.owner === 'agent-then-you') parent.commitment.state = 'needs-review';
      await saveNowState(state);
    });
    send(res, await snapshot());
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

router.get('/goals', async (_req, res) => {
  try {
    const goalsFile = await loadNowGoals();
    send(res, { ok: true, goals: goalsFile.goals });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

router.put('/goals', async (req, res) => {
  try {
    if (!Array.isArray(req.body?.goals)) {
      res.status(400).json({ ok: false, error: 'goals_required' });
      return;
    }
    await withNowLock(async () => {
      const saved = await saveNowGoals({ goals: req.body.goals });
      const state = await loadNowState();
      refreshHoles(state, saved.goals);
      await saveNowState(state);
    });
    send(res, await snapshot());
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

router.post('/signals', async (req, res) => {
  try {
    const goalId = String(req.body?.goalId || '').trim();
    const value = Number(req.body?.value);
    if (!goalId || !Number.isFinite(value)) {
      res.status(400).json({ ok: false, error: 'signal_required' });
      return;
    }
    await appendNowSignal(goalId, value);
    send(res, await snapshot());
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

export default router;
