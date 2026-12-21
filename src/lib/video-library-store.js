/**
 * Video Library — SQLite store (data/video-library.db).
 *
 * One row per shared TikTok post. A row moves queued → processing → kept | rejected, or to
 * `error` when the post could not be read or judged. `duplicate` marks a second share of a post
 * that is already in the library (only possible when the share was a short link).
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const PKG_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const VIDEO_LIBRARY_DB_PATH = path.join(PKG_ROOT, 'data', 'video-library.db');
export const VIDEO_LIBRARY_COVERS_DIR = path.join(PKG_ROOT, 'data', 'video-library', 'covers');
export const VIDEO_LIBRARY_MEDIA_DIR = path.join(PKG_ROOT, 'data', 'video-library', 'media');
export const VIDEO_LIBRARY_PHOTOS_DIR = path.join(PKG_ROOT, 'data', 'video-library', 'photos');

export const ITEM_STATUSES = ['queued', 'processing', 'kept', 'rejected', 'error', 'duplicate'];

/** Columns callers may set through updateItem. Names are fixed here, never taken from input. */
const UPDATABLE_COLUMNS = new Set([
  'source_url',
  'canonical_url',
  'video_id',
  'status',
  'stage',
  'error',
  'error_code',
  'attempts',
  'next_try_at',
  'duplicate_of',
  'judged_at',
  'creator_handle',
  'creator_name',
  'posted_at',
  'duration_s',
  'media',
  'photo_title',
  'photo_count',
  'description',
  'transcript',
  'transcript_source',
  'onscreen_text_json',
  'hashtags_json',
  'stats_json',
  'is_ad',
  'has_cover',
  'evidence',
  'title',
  'summary',
  'use_when',
  'steps_json',
  'kind',
  'domains_json',
  'shelf',
  'named_things_json',
  'checks_json',
  'reason',
  'better_alternative',
  'sources_json',
  'model',
  'usage_json',
  'model_verdict',
  'decided_by',
  'user_note',
]);

const JSON_COLUMNS = {
  onscreen_text_json: 'onscreenText',
  hashtags_json: 'hashtags',
  stats_json: 'stats',
  steps_json: 'steps',
  domains_json: 'domains',
  named_things_json: 'namedThings',
  checks_json: 'checks',
  sources_json: 'sources',
  usage_json: 'usage',
};

/** @type {DatabaseSync | null} */
let dbSingleton = null;
let dbSingletonPath = '';

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function videoLibraryDbPath(env = process.env) {
  const override = String(env.VIDEO_LIBRARY_DB_PATH || '').trim();
  if (override) return path.isAbsolute(override) ? override : path.join(PKG_ROOT, override);
  return VIDEO_LIBRARY_DB_PATH;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function openVideoLibraryDb(env = process.env) {
  const dbPath = videoLibraryDbPath(env);
  if (dbSingleton && dbSingletonPath === dbPath) return dbSingleton;
  mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 4000;
    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_url TEXT NOT NULL,
      canonical_url TEXT NOT NULL DEFAULT '',
      video_id TEXT UNIQUE,
      status TEXT NOT NULL DEFAULT 'queued',
      stage TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT '',
      error_code TEXT NOT NULL DEFAULT '',
      attempts INTEGER NOT NULL DEFAULT 0,
      next_try_at TEXT NOT NULL DEFAULT '',
      duplicate_of INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      judged_at TEXT NOT NULL DEFAULT '',
      creator_handle TEXT NOT NULL DEFAULT '',
      creator_name TEXT NOT NULL DEFAULT '',
      posted_at TEXT NOT NULL DEFAULT '',
      duration_s INTEGER,
      media TEXT NOT NULL DEFAULT 'video',
      description TEXT NOT NULL DEFAULT '',
      transcript TEXT NOT NULL DEFAULT '',
      transcript_source TEXT NOT NULL DEFAULT '',
      onscreen_text_json TEXT NOT NULL DEFAULT '[]',
      hashtags_json TEXT NOT NULL DEFAULT '[]',
      stats_json TEXT NOT NULL DEFAULT '{}',
      is_ad INTEGER NOT NULL DEFAULT 0,
      has_cover INTEGER NOT NULL DEFAULT 0,
      evidence TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      use_when TEXT NOT NULL DEFAULT '',
      steps_json TEXT NOT NULL DEFAULT '[]',
      kind TEXT NOT NULL DEFAULT '',
      domains_json TEXT NOT NULL DEFAULT '[]',
      shelf TEXT NOT NULL DEFAULT '',
      named_things_json TEXT NOT NULL DEFAULT '[]',
      checks_json TEXT NOT NULL DEFAULT '{}',
      reason TEXT NOT NULL DEFAULT '',
      better_alternative TEXT NOT NULL DEFAULT '',
      sources_json TEXT NOT NULL DEFAULT '[]',
      model TEXT NOT NULL DEFAULT '',
      usage_json TEXT NOT NULL DEFAULT '{}',
      model_verdict TEXT NOT NULL DEFAULT '',
      decided_by TEXT NOT NULL DEFAULT '',
      user_note TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_items_status ON items(status, updated_at);
    CREATE TABLE IF NOT EXISTS item_topics (
      item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      topic TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (item_id, topic)
    );
    CREATE INDEX IF NOT EXISTS idx_item_topics_topic ON item_topics(topic);
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS item_projects (
      item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      PRIMARY KEY (item_id, project_id)
    );
    CREATE INDEX IF NOT EXISTS idx_item_projects_project ON item_projects(project_id);
    CREATE TABLE IF NOT EXISTS judge_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER,
      at TEXT NOT NULL,
      model TEXT NOT NULL DEFAULT '',
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      searches INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL
    );
    CREATE INDEX IF NOT EXISTS idx_judge_log_at ON judge_log(at);
  `);
  const columns = new Set(db.prepare('PRAGMA table_info(items)').all().map((c) => String(c.name)));
  if (!columns.has('photo_title')) {
    db.exec("ALTER TABLE items ADD COLUMN photo_title TEXT NOT NULL DEFAULT ''");
  }
  if (!columns.has('photo_count')) {
    db.exec('ALTER TABLE items ADD COLUMN photo_count INTEGER NOT NULL DEFAULT 0');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  dbSingleton = db;
  dbSingletonPath = dbPath;
  return db;
}

function nowIso() {
  return new Date().toISOString();
}

/**
 * @param {string} raw
 * @param {unknown} fallback
 */
function parseJson(raw, fallback) {
  try {
    const v = JSON.parse(String(raw || ''));
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * Lowercase, single-spaced topic name. Returns '' when nothing usable is left.
 * @param {unknown} raw
 */
export function normalizeTopic(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[#"'`<>]/g, '')
    .replace(/[\s_]+/g, ' ')
    .trim()
    .slice(0, 48)
    .trim();
}

/**
 * @param {DatabaseSync} db
 * @param {number} itemId
 * @returns {string[]}
 */
function topicsFor(db, itemId) {
  return db
    .prepare('SELECT topic FROM item_topics WHERE item_id = ? ORDER BY position, topic')
    .all(itemId)
    .map((r) => String(r.topic));
}

/**
 * Row → the shape the API returns. `full` adds the raw transcript. Description is always included
 * so Watch can show the caption without a second fetch.
 * @param {DatabaseSync} db
 * @param {any} row
 * @param {{ full?: boolean }} [opts]
 */
function toPublic(db, row, opts = {}) {
  if (!row) return null;
  /** @type {Record<string, unknown>} */
  const out = {
    id: Number(row.id),
    status: row.status,
    stage: row.stage,
    error: row.error,
    errorCode: row.error_code,
    duplicateOf: row.duplicate_of == null ? null : Number(row.duplicate_of),
    sourceUrl: row.source_url,
    url: row.canonical_url || row.source_url,
    videoId: row.video_id || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    judgedAt: row.judged_at,
    creatorHandle: row.creator_handle,
    creatorName: row.creator_name,
    postedAt: row.posted_at,
    durationS: row.duration_s == null ? null : Number(row.duration_s),
    media: row.media,
    photoTitle: String(row.photo_title || ''),
    photoCount: Number(row.photo_count) || 0,
    // TikTok photo posts with a title are shown with that title as a headline, like an article.
    photoKind: row.media === 'photo' ? (String(row.photo_title || '').trim() ? 'article' : 'album') : '',
    isAd: Boolean(row.is_ad),
    hasCover: Boolean(row.has_cover),
    evidence: row.evidence,
    transcriptSource: row.transcript_source,
    title: row.title,
    summary: row.summary,
    useWhen: row.use_when,
    kind: row.kind,
    shelf: row.shelf,
    reason: row.reason,
    betterAlternative: row.better_alternative,
    model: row.model,
    modelVerdict: row.model_verdict,
    decidedBy: row.decided_by,
    userNote: row.user_note,
    topics: topicsFor(db, Number(row.id)),
    projects: projectsFor(db, Number(row.id)),
    description: String(row.description || ''),
    descriptionSnippet: String(row.description || '').slice(0, 220),
  };
  for (const [col, key] of Object.entries(JSON_COLUMNS)) {
    const fallback = col === 'stats_json' || col === 'checks_json' || col === 'usage_json' ? {} : [];
    out[key] = parseJson(row[col], fallback);
  }
  if (opts.full) out.transcript = row.transcript;
  return out;
}

/**
 * @param {number} id
 * @param {{ full?: boolean }} [opts]
 */
export function getItem(id, opts = {}) {
  const db = openVideoLibraryDb();
  const row = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  return toPublic(db, row, opts);
}

/**
 * @param {string} videoId
 */
export function findItemByVideoId(videoId) {
  const db = openVideoLibraryDb();
  const row = db.prepare('SELECT * FROM items WHERE video_id = ?').get(String(videoId));
  return toPublic(db, row);
}

/**
 * An unresolved share of the same link that is still waiting (short links have no id yet).
 * @param {string} sourceUrl
 */
export function findPendingItemBySourceUrl(sourceUrl) {
  const db = openVideoLibraryDb();
  const row = db
    .prepare(
      `SELECT * FROM items WHERE source_url = ? AND video_id IS NULL AND status IN ('queued', 'processing')
       ORDER BY id DESC LIMIT 1`,
    )
    .get(String(sourceUrl));
  return toPublic(db, row);
}

/**
 * @param {{ sourceUrl: string, canonicalUrl?: string, videoId?: string | null }} input
 */
export function createItem(input) {
  const db = openVideoLibraryDb();
  const ts = nowIso();
  const info = db
    .prepare(
      `INSERT INTO items (source_url, canonical_url, video_id, status, stage, created_at, updated_at)
       VALUES (?, ?, ?, 'queued', 'queued', ?, ?)`,
    )
    .run(String(input.sourceUrl), String(input.canonicalUrl || ''), input.videoId ? String(input.videoId) : null, ts, ts);
  return getItem(Number(info.lastInsertRowid));
}

/**
 * @param {number} id
 * @param {Record<string, unknown>} fields column → value; objects and arrays are stored as JSON
 */
export function updateItem(id, fields) {
  const db = openVideoLibraryDb();
  const cols = [];
  /** @type {(string | number | null)[]} */
  const vals = [];
  for (const [col, value] of Object.entries(fields)) {
    if (!UPDATABLE_COLUMNS.has(col)) throw new Error(`video-library: unknown column ${col}`);
    cols.push(`${col} = ?`);
    if (value == null) vals.push(null);
    else if (typeof value === 'number') vals.push(value);
    else if (typeof value === 'boolean') vals.push(value ? 1 : 0);
    else if (typeof value === 'object') vals.push(JSON.stringify(value));
    else vals.push(String(value));
  }
  cols.push('updated_at = ?');
  vals.push(nowIso());
  vals.push(id);
  db.prepare(`UPDATE items SET ${cols.join(', ')} WHERE id = ?`).run(...vals);
}

/**
 * @param {number} id
 * @param {unknown[]} topics
 */
export function setItemTopics(id, topics) {
  const db = openVideoLibraryDb();
  const clean = [];
  for (const t of Array.isArray(topics) ? topics : []) {
    const topic = normalizeTopic(t);
    if (topic && !clean.includes(topic)) clean.push(topic);
  }
  db.prepare('DELETE FROM item_topics WHERE item_id = ?').run(id);
  const ins = db.prepare('INSERT OR IGNORE INTO item_topics (item_id, topic, position) VALUES (?, ?, ?)');
  clean.slice(0, 6).forEach((topic, i) => ins.run(id, topic, i));
}

/**
 * Project name as typed, with control characters and extra spaces removed.
 * Returns '' when nothing usable is left.
 * @param {unknown} raw
 */
export function normalizeProjectName(raw) {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48)
    .trim();
}

/**
 * @param {DatabaseSync} db
 * @param {number} itemId
 * @returns {{ id: number, name: string }[]}
 */
function projectsFor(db, itemId) {
  return db
    .prepare(
      `SELECT p.id AS id, p.name AS name FROM projects p
       JOIN item_projects ip ON ip.project_id = p.id
       WHERE ip.item_id = ?
       ORDER BY p.name COLLATE NOCASE`,
    )
    .all(itemId)
    .map((r) => ({ id: Number(r.id), name: String(r.name) }));
}

/**
 * Create a project, or return the existing one when the name already exists.
 * @param {unknown} rawName
 * @returns {{ id: number, name: string, created: boolean } | null}
 */
export function createProject(rawName) {
  const name = normalizeProjectName(rawName);
  if (!name) return null;
  const db = openVideoLibraryDb();
  const existing = db.prepare('SELECT id, name FROM projects WHERE name = ? COLLATE NOCASE').get(name);
  if (existing) return { id: Number(existing.id), name: String(existing.name), created: false };
  const info = db.prepare('INSERT INTO projects (name, created_at) VALUES (?, ?)').run(name, nowIso());
  return { id: Number(info.lastInsertRowid), name, created: true };
}

/**
 * @param {number} itemId
 * @param {number} projectId
 */
export function addItemProject(itemId, projectId) {
  const db = openVideoLibraryDb();
  const item = db.prepare('SELECT id FROM items WHERE id = ?').get(itemId);
  const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
  if (!item || !project) return false;
  db.prepare('INSERT OR IGNORE INTO item_projects (item_id, project_id) VALUES (?, ?)').run(itemId, projectId);
  return true;
}

/**
 * @param {number} itemId
 * @param {number} projectId
 */
export function removeItemProject(itemId, projectId) {
  const db = openVideoLibraryDb();
  return (
    Number(db.prepare('DELETE FROM item_projects WHERE item_id = ? AND project_id = ?').run(itemId, projectId).changes) >
    0
  );
}

/**
 * Projects, with how many kept videos are in each.
 * @returns {{ id: number, name: string, count: number }[]}
 */
export function listProjects() {
  const db = openVideoLibraryDb();
  return db
    .prepare(
      `SELECT p.id AS id, p.name AS name, COUNT(i.id) AS n
       FROM projects p
       LEFT JOIN item_projects ip ON ip.project_id = p.id
       LEFT JOIN items i ON i.id = ip.item_id AND i.status = 'kept'
       GROUP BY p.id
       ORDER BY p.name COLLATE NOCASE`,
    )
    .all()
    .map((r) => ({ id: Number(r.id), name: String(r.name), count: Number(r.n) }));
}

/**
 * @param {number} id
 */
export function deleteItem(id) {
  const db = openVideoLibraryDb();
  db.prepare('DELETE FROM item_topics WHERE item_id = ?').run(id);
  db.prepare('DELETE FROM item_projects WHERE item_id = ?').run(id);
  return Number(db.prepare('DELETE FROM items WHERE id = ?').run(id).changes) > 0;
}

/**
 * Next row the worker should pick up.
 */
export function nextQueuedItem() {
  const db = openVideoLibraryDb();
  const row = db
    .prepare(
      `SELECT * FROM items WHERE status = 'queued' AND (next_try_at = '' OR next_try_at <= ?)
       ORDER BY id LIMIT 1`,
    )
    .get(nowIso());
  return row ? { id: Number(row.id), row } : null;
}

/**
 * @param {number} id
 */
export function getItemRow(id) {
  return openVideoLibraryDb().prepare('SELECT * FROM items WHERE id = ?').get(id) || null;
}

/** A crash or restart mid-check leaves rows in `processing`; put them back in line. */
export function requeueInterruptedItems() {
  const db = openVideoLibraryDb();
  return Number(
    db
      .prepare(`UPDATE items SET status = 'queued', stage = 'queued', updated_at = ? WHERE status = 'processing'`)
      .run(nowIso()).changes,
  );
}

export function countsByStatus() {
  const db = openVideoLibraryDb();
  /** @type {Record<string, number>} */
  const counts = { queued: 0, processing: 0, kept: 0, rejected: 0, error: 0, duplicate: 0 };
  for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM items GROUP BY status').all()) {
    counts[String(r.status)] = Number(r.n);
  }
  return counts;
}

/**
 * @param {string} s
 */
function likePattern(s) {
  return `%${String(s).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

const SEARCH_COLUMNS = [
  'i.title',
  'i.summary',
  'i.use_when',
  'i.reason',
  'i.better_alternative',
  'i.named_things_json',
  'i.steps_json',
  'i.creator_handle',
  'i.creator_name',
  'i.description',
  'i.transcript',
  'i.kind',
  'i.domains_json',
];

/** Six top-level category doors and the video domains each one owns. */
export const VIDEO_LIBRARY_FOLDERS = [
  {
    id: 'workbench',
    name: 'Workbench',
    opens: 'The app, the course, and the tools you sit down to use.',
    domains: ['models-and-agents', 'coding-craft', 'security-and-privacy', 'product-and-interface', 'electronics'],
  },
  {
    id: 'mind',
    name: 'Mind and body',
    opens: 'Advice, health, relationships, and study.',
    domains: ['body-and-health', 'relationships'],
  },
  {
    id: 'play',
    name: 'Play',
    opens: 'Music, trips, jokes, and videos to pass on.',
    domains: ['events-and-play'],
  },
  {
    id: 'work',
    name: 'Work',
    opens: 'The business, the money, and getting hired.',
    domains: ['career', 'offers-and-sales', 'brand-and-content', 'money', 'people'],
  },
  {
    id: 'home',
    name: 'Home',
    opens: 'Land, kitchen, and fixing things.',
    domains: ['homestead-and-grow', 'food', 'fabrication-and-repair'],
  },
  {
    id: 'studio',
    name: 'Studio',
    opens: 'Art, clothes, and how you look.',
    domains: ['taste-and-culture', 'fiber'],
  },
];

/**
 * @param {unknown} raw
 */
export function findVideoLibraryFolder(raw) {
  const id = String(raw || '').trim().toLowerCase();
  if (!id) return null;
  return VIDEO_LIBRARY_FOLDERS.find((f) => f.id === id) || null;
}

/**
 * @param {{ statuses: string[], folder?: string, topic?: string, topics?: string[], projectId?: number, q?: string, limit?: number, offset?: number }} query
 */
export function listItems(query) {
  const db = openVideoLibraryDb();
  const statuses = (query.statuses || []).filter((s) => ITEM_STATUSES.includes(s));
  if (!statuses.length) return { items: [], total: 0 };

  const where = [`i.status IN (${statuses.map(() => '?').join(', ')})`];
  /** @type {(string | number)[]} */
  const params = [...statuses];

  const folder = findVideoLibraryFolder(query.folder);
  if (folder && folder.domains.length) {
    where.push(
      `EXISTS (SELECT 1 FROM json_each(i.domains_json) d WHERE d.value IN (${folder.domains.map(() => '?').join(', ')}))`,
    );
    params.push(...folder.domains);
  }

  /** @type {string[]} */
  const topics = [];
  const rawTopics = Array.isArray(query.topics) ? query.topics : [];
  for (const raw of [...rawTopics, query.topic]) {
    const t = normalizeTopic(raw);
    if (t && !topics.includes(t)) topics.push(t);
  }
  if (topics.length) {
    where.push(
      `EXISTS (SELECT 1 FROM item_topics t WHERE t.item_id = i.id AND t.topic IN (${topics.map(() => '?').join(', ')}))`,
    );
    params.push(...topics);
  }

  const projectId = Number(query.projectId);
  if (Number.isInteger(projectId) && projectId > 0) {
    where.push('EXISTS (SELECT 1 FROM item_projects ip WHERE ip.item_id = i.id AND ip.project_id = ?)');
    params.push(projectId);
  }

  // Every word must appear somewhere on the card, in the video's own text, or in a topic name.
  const words = String(query.q || '')
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean)
    .slice(0, 8);
  for (const word of words) {
    const pat = likePattern(word);
    const ors = SEARCH_COLUMNS.map((c) => `${c} LIKE ? ESCAPE '\\'`);
    ors.push(`EXISTS (SELECT 1 FROM item_topics t WHERE t.item_id = i.id AND t.topic LIKE ? ESCAPE '\\')`);
    ors.push(
      `EXISTS (SELECT 1 FROM item_projects ip JOIN projects p ON p.id = ip.project_id WHERE ip.item_id = i.id AND p.name LIKE ? ESCAPE '\\')`,
    );
    where.push(`(${ors.join(' OR ')})`);
    for (let k = 0; k < ors.length; k += 1) params.push(pat);
  }

  const limit = Math.min(Math.max(Number(query.limit) || 60, 1), 500);
  const offset = Math.max(Number(query.offset) || 0, 0);
  const whereSql = where.join(' AND ');
  const total = Number(db.prepare(`SELECT COUNT(*) AS n FROM items i WHERE ${whereSql}`).get(...params)?.n || 0);
  const rows = db
    .prepare(
      `SELECT i.* FROM items i WHERE ${whereSql}
       ORDER BY COALESCE(NULLIF(i.judged_at, ''), i.created_at) DESC, i.id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset);
  return { items: rows.map((r) => toPublic(db, r)), total };
}

/**
 * Topics on kept videos (optionally scoped to one category folder), most-used first.
 * @param {{ folder?: string }} [opts]
 * @returns {{ topic: string, count: number }[]}
 */
export function listTopics(opts = {}) {
  const db = openVideoLibraryDb();
  const folder = findVideoLibraryFolder(opts.folder);
  if (folder && folder.domains.length) {
    return db
      .prepare(
        `SELECT t.topic AS topic, COUNT(*) AS n FROM item_topics t
         JOIN items i ON i.id = t.item_id
         WHERE i.status = 'kept'
           AND EXISTS (SELECT 1 FROM json_each(i.domains_json) d WHERE d.value IN (${folder.domains.map(() => '?').join(', ')}))
         GROUP BY t.topic ORDER BY n DESC, t.topic ASC`,
      )
      .all(...folder.domains)
      .map((r) => ({ topic: String(r.topic), count: Number(r.n) }));
  }
  return db
    .prepare(
      `SELECT t.topic AS topic, COUNT(*) AS n FROM item_topics t
       JOIN items i ON i.id = t.item_id
       WHERE i.status = 'kept'
       GROUP BY t.topic ORDER BY n DESC, t.topic ASC`,
    )
    .all()
    .map((r) => ({ topic: String(r.topic), count: Number(r.n) }));
}

/**
 * Top-level category folders with live kept-video counts.
 * @returns {{ id: string, name: string, opens: string, count: number }[]}
 */
export function listFolders() {
  const db = openVideoLibraryDb();
  return VIDEO_LIBRARY_FOLDERS.map((folder) => {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n FROM items i
         WHERE i.status = 'kept'
           AND EXISTS (SELECT 1 FROM json_each(i.domains_json) d WHERE d.value IN (${folder.domains.map(() => '?').join(', ')}))`,
      )
      .get(...folder.domains);
    return {
      id: folder.id,
      name: folder.name,
      opens: folder.opens,
      count: Number(row?.n || 0),
    };
  });
}

/**
 * @param {{ itemId: number, model: string, inputTokens: number, outputTokens: number, searches: number, costUsd: number | null }} entry
 */
export function logJudgeRun(entry) {
  openVideoLibraryDb()
    .prepare(
      `INSERT INTO judge_log (item_id, at, model, input_tokens, output_tokens, searches, cost_usd)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      entry.itemId,
      nowIso(),
      String(entry.model || ''),
      Math.round(Number(entry.inputTokens) || 0),
      Math.round(Number(entry.outputTokens) || 0),
      Math.round(Number(entry.searches) || 0),
      entry.costUsd == null ? null : Number(entry.costUsd),
    );
}

/**
 * Model runs and estimated spend since an ISO timestamp.
 * @param {string} sinceIso
 */
export function judgeUsageSince(sinceIso) {
  const row = openVideoLibraryDb()
    .prepare(
      `SELECT COUNT(*) AS runs, COALESCE(SUM(cost_usd), 0) AS cost, SUM(cost_usd IS NULL) AS unpriced
       FROM judge_log WHERE at >= ?`,
    )
    .get(sinceIso);
  return {
    runs: Number(row?.runs || 0),
    costUsd: Number(row?.cost || 0),
    unpricedRuns: Number(row?.unpriced || 0),
  };
}
