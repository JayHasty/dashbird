/**
 * Where a sitting can be done, and which sittings belong on this device.
 * Home is the weather location. The vehicle is there. Van work stays behind
 * the Ambo tag until that tag is on.
 */
import { newId, normalizeParent } from './now-model.js';

const HOME_KM = 40;

/**
 * @param {number} lat1
 * @param {number} lon1
 * @param {number} lat2
 * @param {number} lon2
 */
export function distanceKm(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * @param {{
 *   home?: { lat?: number, lon?: number } | null,
 *   place?: { lat?: number, lon?: number, shortLabel?: string } | null,
 *   device?: string,
 *   ambo?: boolean,
 * }} input
 */
export function buildContext(input) {
  const onComputer = input?.device !== 'phone';
  const ambo = input?.ambo === true;
  let atHome = null;
  const home = input?.home;
  const place = input?.place;
  if (
    home && Number.isFinite(Number(home.lat)) && Number.isFinite(Number(home.lon))
    && place && Number.isFinite(Number(place.lat)) && Number.isFinite(Number(place.lon))
  ) {
    atHome = distanceKm(Number(home.lat), Number(home.lon), Number(place.lat), Number(place.lon)) <= HOME_KM;
  }
  const where = atHome == null ? 'Location unknown' : atHome ? 'Home' : (place?.shortLabel || 'Away');
  const device = onComputer ? 'computer' : 'phone';
  let line = `${where} · ${device}.`;
  if (ambo) line = `Ambo. These are separate jobs at the van. ${line}`;
  else if (!onComputer) line += ' Calls and phone tasks only.';
  else if (atHome === false) line += ' Computer work is in front. Van work stays under Ambo.';
  else line += ' Van work stays under Ambo.';
  return { atHome, onComputer, device, ambo, label: where, line };
}

/**
 * @param {Record<string, unknown>} parent
 * @param {ReturnType<typeof buildContext>} ctx
 */
export function parentFits(parent, ctx) {
  const van = parent?.tag === 'ambo' || parent?.where === 'van';
  if (ctx.ambo) return van;
  if (van) return false;
  if (parent?.where === 'home' && ctx.atHome !== true) return false;
  if (!ctx.onComputer && parent?.device === 'computer') return false;
  return true;
}

/**
 * @param {Record<string, unknown>[]} parents
 */
export function rankTagged(parents) {
  const orderedParents = [...parents].sort(
    (a, b) => (Number(a.priority) || 50) - (Number(b.priority) || 50),
  );
  const ordered = orderedParents.map((parent) => ({
    parentId: parent.id,
    commitmentId: parent.commitment?.id,
    reason: 'At the van. Higher on the list is the one to do first.',
  }));
  return { now: ordered[0] || null, queue: ordered.slice(1), lane: [], ordered };
}

/**
 * One-time reshape from the place and device answers.
 * @param {{ parents?: Record<string, unknown>[], holes?: Record<string, unknown>[], pin?: { commitmentId?: string } | null, incubator?: Record<string, unknown>[], placeApplied?: boolean, moneyFloor?: number }} state
 */
export function applyPlaceCatalog(state) {
  if (state.placeApplied) return state;
  const drop = /change the oil|couch on risers|susan|america'?s mailbox|lovable|portfolio and public profiles/i;
  const removed = new Set();
  state.parents = (state.parents || []).filter((parent) => {
    const title = String(parent?.commitment?.title || '');
    if (!drop.test(title)) return true;
    removed.add(parent.id);
    if (state.pin?.commitmentId && state.pin.commitmentId === parent?.commitment?.id) state.pin = null;
    return false;
  });

  const ambo = (state.parents || []).find((parent) => /ambo/i.test(String(parent?.commitment?.title || '')));
  if (ambo) {
    removed.add(ambo.id);
    if (state.pin?.commitmentId === ambo.commitment?.id) state.pin = null;
    const steps = [...(ambo.checklist || []), ...(ambo.steps || [])]
      .filter((step) => step?.who !== 'agent');
    const pieces = steps.length ? steps : [{ text: 'Ambo build' }];
    const made = pieces.map((step, index) => sitting({
      title: String(step.text || 'Ambo job').slice(0, 140),
      outcome: String(step.text || ''),
      where: 'van',
      tag: 'ambo',
      device: 'either',
      priority: index + 1,
    }));
    state.parents = state.parents.filter((parent) => parent.id !== ambo.id).concat(made);
  }

  const oscar = (state.parents || []).find((parent) => /oscar/i.test(String(parent?.commitment?.title || '')));
  if (oscar) {
    removed.add(oscar.id);
    const made = [
      ['Respond to the board member email', 'Oscar board member'],
      ['Follow up with Jeff Afrika', 'Jeff Afrika'],
      ['Plan the October PR visit for SESA', 'SESA Puerto Rico'],
    ].map(([title, query], index) => sitting({
      title,
      outcome: title,
      device: 'computer',
      where: 'anywhere',
      priority: index + 1,
      mailCheck: true,
      mailQuery: query,
      checklist: [
        { text: `Pull the latest mail on ${query} and write where this left off`, who: 'agent', approval: 'waiting' },
        { text: title, who: 'you' },
      ],
    }));
    state.parents = state.parents.filter((parent) => parent.id !== oscar.id).concat(made);
  }

  /** @type {Record<string, unknown>[]} */
  const ideas = [...(state.incubator || [])];
  state.parents = (state.parents || []).filter((parent) => {
    const title = String(parent?.commitment?.title || parent?.question || '');
    const idea = /business idea|earring/i.test(title) || parent.type === 'inquiry' || parent.type === 'venture';
    if (!idea) return true;
    removed.add(parent.id);
    ideas.push({
      id: parent.id || newId(),
      title: title || 'Idea',
      note: String(parent.note || parent.question || parent.thesis || ''),
      goNoGo: '',
      founderNotes: '',
    });
    return false;
  });
  state.incubator = ideas;

  for (const parent of state.parents || []) {
    const title = String(parent?.commitment?.title || '');
    if (/kaiser/i.test(title)) tag(parent, { device: 'phone', where: 'anywhere', mailCheck: true, mailQuery: 'Kaiser' });
    else if (/western management/i.test(title)) tag(parent, { device: 'computer', where: 'anywhere', mailCheck: true, mailQuery: 'Western Management' });
    else if (/usaa/i.test(title)) tag(parent, { device: 'computer', where: 'anywhere', mailCheck: true, mailQuery: 'USAA claim' });
    else if (/tax/i.test(title)) tag(parent, { device: 'computer', where: 'anywhere', mailCheck: true, mailQuery: 'IRS OR 1099 OR tax filing' });
    else if (/bank/i.test(title)) tag(parent, { device: 'computer', where: 'anywhere' });
    else if (/\brm\b/i.test(title)) tag(parent, { device: 'computer', where: 'anywhere', mailCheck: true, mailQuery: 'RM next steps' });
  }

  state.holes = (state.holes || []).filter((hole) => !removed.has(hole?.fills?.parentId));
  state.moneyFloor = 150000;
  state.placeApplied = true;
  return state;
}

/**
 * @param {Record<string, unknown>} parent
 * @param {Record<string, unknown>} fields
 */
function tag(parent, fields) {
  Object.assign(parent, fields);
}

/**
 * @param {Record<string, unknown>} fields
 */
function sitting(fields) {
  const checklist = fields.checklist || [{ text: fields.title, who: 'you' }];
  return normalizeParent({
    type: 'errand',
    outcome: fields.outcome || fields.title,
    where: fields.where || 'anywhere',
    device: fields.device || 'either',
    tag: fields.tag,
    priority: fields.priority,
    mailCheck: fields.mailCheck === true,
    mailQuery: fields.mailQuery,
    commitment: { title: fields.title, owner: 'you', state: 'nominated', mode: 'do' },
    checklist,
  });
}
