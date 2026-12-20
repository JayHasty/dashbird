/**
 * Signal group intake. Dashbird links as a secondary device (QR) via
 * signal-cli-rest-api and copies event posts from the groups you pick.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInviteImage, parseInviteText } from './events-finder-invite-parse.js';
import { parseMultipleEvents } from './events-finder-multi-event.js';
import {
  extractSignalInbound,
  signalGroupAllowed,
  signalGroupKey,
  signalGroupTitle,
  signalLooksLikeNewsletter,
  signalMessageWorthParsing,
  splitSignalDayBlocks,
} from './events-finder-signal-message.js';
import { extractHttpUrls } from './events-finder-event-url.js';
import { assertPublicHttpUrl } from './public-http-url.js';
import { deleteEventsFinderByIds, upsertEventsFinderEvents } from './events-finder-store.js';

export {
  extractSignalInbound,
  isSignalIntakeEvent,
  signalGroupAllowed,
  signalGroupKey,
  signalMessageWorthParsing,
} from './events-finder-signal-message.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..', '..');

/** @type {WebSocket | null} */
let receiveSocket = null;
/** @type {string} */
let receiveAccount = '';
/** @type {ReturnType<typeof setTimeout> | null} */
let reconnectTimer = null;
/** @type {Promise<void>} */
let ingestChain = Promise.resolve();
const seenKeys = new Set();

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function signalEventsEnabled(env = process.env) {
  const flag = String(env.SIGNAL_EVENTS_ENABLED || '').trim().toLowerCase();
  if (flag === '0' || flag === 'false' || flag === 'off') return false;
  return true;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function signalCliUrl(env = process.env) {
  return String(env.SIGNAL_CLI_URL || 'http://signal:8080').trim().replace(/\/$/, '');
}

/**
 * @param {unknown} account
 */
export function signalAccountId(account) {
  if (!account || typeof account !== 'object') return '';
  const row = /** @type {Record<string, unknown>} */ (account);
  const number = String(row.number || row.phoneNumber || '').trim();
  if (number) return number;
  return String(row.aci || row.uuid || row.account || '').trim();
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
function groupsPath(env = process.env) {
  const override = String(env.SIGNAL_GROUPS_PATH || '').trim();
  if (override) return path.resolve(override);
  return path.join(ROOT, 'data', 'signal-groups.json');
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]}
 */
export function loadSignalGroupIds(env = process.env) {
  const fromEnv = String(env.SIGNAL_GROUP_IDS || '')
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (fromEnv.length) return fromEnv;
  try {
    const parsed = JSON.parse(readFileSync(groupsPath(env), 'utf8'));
    const ids = Array.isArray(parsed?.groupIds) ? parsed.groupIds : [];
    return ids.map((id) => String(id || '').trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * @param {string[]} groupIds
 * @param {NodeJS.ProcessEnv} [env]
 */
export function saveSignalGroupIds(groupIds, env = process.env) {
  const ids = [...new Set((Array.isArray(groupIds) ? groupIds : []).map((id) => String(id || '').trim()).filter(Boolean))].slice(0, 20);
  const file = groupsPath(env);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ groupIds: ids, updatedAt: new Date().toISOString() }, null, 2)}\n`);
  return ids;
}

/**
 * @param {string} account
 */
function accountPath(account) {
  return encodeURIComponent(account);
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function signalListAccounts(env = process.env) {
  const r = await fetch(`${signalCliUrl(env)}/v1/accounts`, {
    signal: AbortSignal.timeout(12_000),
  });
  if (!r.ok) {
    const detail = await r.text().catch(() => '');
    throw new Error(`signal_accounts_${r.status}:${detail.slice(0, 160)}`);
  }
  const body = await r.json().catch(() => []);
  return Array.isArray(body) ? body : [];
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function signalLinkedAccount(env = process.env) {
  const accounts = await signalListAccounts(env);
  const id = signalAccountId(accounts[0]);
  return { accounts, id };
}

/**
 * @param {string} account
 * @param {NodeJS.ProcessEnv} [env]
 */
/**
 * Group names from the linked account's local store.
 * The REST group list blocks for minutes on a large account, so the picker reads this instead.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function signalGroupsFromStore(env = process.env) {
  const override = String(env.SIGNAL_ACCOUNT_DB || '').trim();
  /** @type {string[]} */
  const files = [];
  if (override) files.push(override);
  else {
    const root = path.join(ROOT, 'data', 'signal-cli', 'data');
    try {
      for (const ent of readdirSync(root, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const file = path.join(root, ent.name, 'account.db');
        if (existsSync(file)) files.push(file);
      }
    } catch {
      return [];
    }
  }
  /** @type {Array<{ id: string, internalId: string, name: string }>} */
  const groups = [];
  for (const file of files) {
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const rows = db.prepare('SELECT group_id, group_data, blocked FROM group_v2').all();
      for (const row of rows) {
        if (row.blocked) continue;
        if (!row.group_id || !row.group_data) continue;
        const name = signalGroupTitle(row.group_data);
        if (!name) continue;
        groups.push({
          id: Buffer.from(row.group_id).toString('base64'),
          internalId: '',
          name,
        });
      }
    } catch (e) {
      console.warn('[signal] group store read failed:', String(e?.message || e).slice(0, 160));
    } finally {
      try {
        db?.close();
      } catch {
        /* ignore */
      }
    }
  }
  groups.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return groups;
}

export async function signalListGroups(account, env = process.env) {
  const r = await fetch(`${signalCliUrl(env)}/v1/groups/${accountPath(account)}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) {
    const detail = await r.text().catch(() => '');
    throw new Error(`signal_groups_${r.status}:${detail.slice(0, 160)}`);
  }
  const body = await r.json().catch(() => []);
  const rows = Array.isArray(body) ? body : [];
  return rows
    .map((row) => {
      const item = row && typeof row === 'object' ? /** @type {Record<string, unknown>} */ (row) : {};
      const id = String(item.id || item.internal_id || '').trim();
      return {
        id,
        internalId: String(item.internal_id || '').trim(),
        name: String(item.name || 'Untitled group').trim() || 'Untitled group',
      };
    })
    .filter((row) => row.id);
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<Buffer>}
 */
export async function signalLinkQrPng(env = process.env) {
  const url = `${signalCliUrl(env)}/v1/qrcodelink?device_name=${encodeURIComponent('Dashbird')}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(25_000) });
  const buf = Buffer.from(await r.arrayBuffer());
  if (!r.ok || buf[0] !== 0x89) {
    throw new Error(`signal_qr_${r.status}:${buf.toString('utf8').slice(0, 180)}`);
  }
  return buf;
}

/**
 * @param {string} attachmentId
 * @param {NodeJS.ProcessEnv} [env]
 */
async function downloadAttachment(attachmentId, env) {
  const r = await fetch(`${signalCliUrl(env)}/v1/attachments/${encodeURIComponent(attachmentId)}`, {
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) return null;
  const buf = Buffer.from(await r.arrayBuffer());
  if (!buf.length) return null;
  const type = String(r.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
  return { buffer: buf, mimeType: type.startsWith('image/') ? type : 'image/jpeg' };
}

/**
 * @param {Buffer} buffer
 * @param {string} filename
 */
function savePublicImage(buffer, filename) {
  const dir = path.join(ROOT, 'public', 'data', 'signal-events');
  mkdirSync(dir, { recursive: true });
  const safe = filename.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80);
  writeFileSync(path.join(dir, safe), buffer);
  return `/data/signal-events/${safe}`;
}

/**
 * @param {string} url
 */
async function linkedPageText(url) {
  try {
    const safe = await assertPublicHttpUrl(url);
    const r = await fetch(safe, {
      signal: AbortSignal.timeout(12_000),
      headers: { 'user-agent': 'Dashbird' },
      redirect: 'follow',
    });
    if (!r.ok) return '';
    const html = await r.text();
    return html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 3500);
  } catch {
    return '';
  }
}

/**
 * @param {string} text
 */
async function textWithLinkedPage(text) {
  const blob = String(text || '').trim();
  const url = extractHttpUrls(blob)[0];
  if (!url) return blob;
  const page = await linkedPageText(url);
  return page ? `${blob}\n\nLinked page:\n${page}` : blob;
}

export async function ingestSignalInbound(inbound, env = process.env) {
  if (!inbound) return { ok: false, error: 'empty' };
  if (!signalMessageWorthParsing(inbound)) return { ok: false, error: 'not_eventish' };
  if (signalLooksLikeNewsletter(inbound.text)) return { ok: false, error: 'not_an_event' };
  const allowed = loadSignalGroupIds(env);
  if (!signalGroupAllowed(inbound.groupId, allowed)) return { ok: false, error: 'group_not_selected' };

  const images = inbound.attachments.filter((item) => String(item.contentType || '').startsWith('image/'));
  let imageUrl = null;
  /** @type {Record<string, unknown>[]} */
  const events = [];
  const blocks = splitSignalDayBlocks(inbound.text);
  const many = blocks.length > 1;

  /** @type {Array<{ mimeType: string, base64: string }>} */
  const imageInputs = [];
  for (const [index, image] of images.slice(0, 8).entries()) {
    const file = await downloadAttachment(image.id, env);
    if (!file) continue;
    const ext = file.mimeType.includes('png') ? 'png' : 'jpg';
    const saved = savePublicImage(file.buffer, `${inbound.timestamp}-${index}.${ext}`);
    if (!imageUrl) imageUrl = saved;
    imageInputs.push({ mimeType: file.mimeType, base64: file.buffer.toString('base64') });
  }

  const multiText = await textWithLinkedPage(inbound.text);
  const multi = await parseMultipleEvents(
    { text: multiText, images: imageInputs, defaultImageUrl: imageUrl },
    env,
  );
  if (multi.ok && (multi.events.length > 1 || (multi.events.length === 1 && !many))) {
    const group = `signal:${signalGroupKey(inbound.groupId)}:${inbound.timestamp}`;
    events.push(...multi.events.map((event, index) => ({
      ...event,
      raw: {
        via: 'signal',
        multiEventGroup: group,
        multiEventIndex: index,
        supersededIds: [group],
      },
    })));
  }

  if (!events.length && !many && images.length && !imageInputs.length) {
    const file = await downloadAttachment(images[0].id, env);
    if (file) {
      const ext = file.mimeType.includes('png') ? 'png' : 'jpg';
      imageUrl = savePublicImage(file.buffer, `${inbound.timestamp}.${ext}`);
      const caption = await textWithLinkedPage(inbound.text);
      const parsed = await parseInviteImage(
        {
          mimeType: file.mimeType,
          base64: file.buffer.toString('base64'),
          caption,
        },
        env,
        { defaultImageUrl: imageUrl },
      );
      if (parsed.ok && parsed.event) events.push(parsed.event);
    }
  }

  const pieces = events.length ? [] : many ? blocks : [inbound.text];
  for (const piece of pieces) {
    const blob = await textWithLinkedPage(piece);
    const parsed = await parseInviteText(blob, env, { defaultImageUrl: imageUrl });
    if (parsed.ok && parsed.event) events.push(parsed.event);
  }

  if (!events.length) return { ok: false, error: 'not_an_event' };

  const rows = events.map((event, index) => ({
    ...event,
    id: `signal:${signalGroupKey(inbound.groupId)}:${inbound.timestamp}${events.length > 1 ? `:${index}` : ''}`,
    source: 'signal',
    imageUrl: imageUrl || event.imageUrl || null,
    raw: {
      ...(event.raw && typeof event.raw === 'object' ? event.raw : {}),
      via: 'signal',
      groupId: inbound.groupId,
      sender: inbound.sender || null,
      timestamp: inbound.timestamp,
      multiEventGroup: events.length > 1
        ? `signal:${signalGroupKey(inbound.groupId)}:${inbound.timestamp}`
        : undefined,
    },
  }));
  const upsert = upsertEventsFinderEvents(rows, env);
  if (rows.length > 1) {
    deleteEventsFinderByIds([`signal:${signalGroupKey(inbound.groupId)}:${inbound.timestamp}`], env);
  }
  console.log(`[signal] saved ${rows.length} (${String(rows[0].title).slice(0, 60)})`);
  return { ok: true, event: rows[0], events: rows, upserted: upsert?.upserted ?? 0 };
}

/**
 * @param {string} raw
 * @param {NodeJS.ProcessEnv} env
 */
async function handleReceiveText(raw, env) {
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return;
  }
  const inbound = extractSignalInbound(payload);
  if (!inbound) return;
  const key = `${inbound.groupId}:${inbound.timestamp}`;
  if (seenKeys.has(key)) return;
  seenKeys.add(key);
  if (seenKeys.size > 4000) {
    const first = seenKeys.values().next().value;
    if (first) seenKeys.delete(first);
  }
  try {
    await ingestSignalInbound(inbound, env);
  } catch (e) {
    console.warn('[signal] ingest failed:', String(e?.message || e).slice(0, 180));
  }
}

/**
 * @param {string} account
 * @param {NodeJS.ProcessEnv} env
 */
function connectReceive(account, env) {
  if (receiveSocket && receiveAccount === account && receiveSocket.readyState === WebSocket.OPEN) return;
  try {
    receiveSocket?.close();
  } catch {
    /* ignore */
  }
  receiveAccount = account;
  const wsBase = signalCliUrl(env).replace(/^http/i, 'ws');
  const ws = new WebSocket(`${wsBase}/v1/receive/${accountPath(account)}`);
  receiveSocket = ws;
  ws.addEventListener('open', () => {
    console.log('[signal] listening for group posts');
  });
  ws.addEventListener('message', (ev) => {
    const text = typeof ev.data === 'string' ? ev.data : '';
    if (!text) return;
    ingestChain = ingestChain
      .then(() => handleReceiveText(text, env))
      .catch((e) => console.warn('[signal]', String(e?.message || e).slice(0, 160)));
  });
  ws.addEventListener('close', () => {
    if (receiveSocket !== ws) return;
    receiveSocket = null;
    scheduleReconnect(env);
  });
  ws.addEventListener('error', () => {
    try {
      ws.close();
    } catch {
      /* ignore */
    }
  });
}

/**
 * @param {NodeJS.ProcessEnv} env
 */
function scheduleReconnect(env) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void ensureReceive(env);
  }, 15_000);
  if (typeof reconnectTimer.unref === 'function') reconnectTimer.unref();
}

/**
 * @param {NodeJS.ProcessEnv} env
 */
async function ensureReceive(env) {
  if (!signalEventsEnabled(env)) return;
  try {
    const linked = await signalLinkedAccount(env);
    if (!linked.id) return;
    connectReceive(linked.id, env);
  } catch (e) {
    console.warn('[signal] receive not ready:', String(e?.message || e).slice(0, 160));
    scheduleReconnect(env);
  }
}

/**
 * Keep a receive socket open inside the dashboard process.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function startSignalEventsPoller(env = process.env) {
  if (!signalEventsEnabled(env)) {
    console.log('[signal] intake disabled (SIGNAL_EVENTS_ENABLED=0)');
    return;
  }
  console.log(`[signal] intake on ${signalCliUrl(env)} — link a device at /signal-link.html`);
  const kick = setTimeout(() => {
    void ensureReceive(env);
  }, 8_000);
  if (typeof kick.unref === 'function') kick.unref();
  const timer = setInterval(() => {
    void ensureReceive(env);
  }, 60_000);
  if (typeof timer.unref === 'function') timer.unref();
}
