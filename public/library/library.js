/**
 * Library page. Everything that came from TikTok or the model is written with textContent —
 * never innerHTML — and links are only made from http(s) URLs.
 */
const API = '/api/video-library';
const PAGE_SIZE = 40;

/** Check key, then the label to show for pass, fail and unsure. */
const CHECKS = [
  ['accurate', 'True', 'Not accurate', "Couldn't confirm it's true"],
  ['best_option', 'A top option', 'Better option exists', "Couldn't tell if it's a top option"],
  ['current', 'Up to date', 'Out of date', "Couldn't confirm it's current"],
  ['uncontroversial', 'No controversy', 'Controversy', "Couldn't rule out controversy"],
  ['useful', 'Useful', 'Not useful', 'Possibly useful'],
];

/** Default category doors before the live counts arrive from /api/video-library/topics. */
const DEFAULT_FOLDERS = [
  { id: 'workbench', name: 'Workbench', opens: 'The app, the course, and the tools you sit down to use.', count: 0 },
  { id: 'mind', name: 'Mind and body', opens: 'Advice, health, relationships, and study.', count: 0 },
  { id: 'play', name: 'Play', opens: 'Music, trips, jokes, and videos to pass on.', count: 0 },
  { id: 'work', name: 'Work', opens: 'The business, the money, and getting hired.', count: 0 },
  { id: 'home', name: 'Home', opens: 'Land, kitchen, and fixing things.', count: 0 },
  { id: 'studio', name: 'Studio', opens: 'Art, clothes, and how you look.', count: 0 },
];

const state = {
  tab: 'kept',
  /** @type {string} */
  folder: '',
  /** @type {{ id: string, name: string, opens: string, count: number }[]} */
  folders: DEFAULT_FOLDERS.map((f) => ({ ...f })),
  /** @type {string[]} */
  selectedTopics: [],
  q: '',
  /** @type {{ topic: string, count: number }[]} */
  topics: [],
  /** @type {{ id: number, name: string, count: number }[]} */
  projects: [],
  projectId: 0,
  /** @type {any} */
  status: null,
  /** @type {any[]} */
  kept: [],
  keptTotal: 0,
  /** @type {any[]} */
  rejected: [],
  rejectedTotal: 0,
  /** @type {any[]} */
  pending: [],
  /** @type {number | null} */
  watchId: null,
  /** @type {any} */
  watched: null,
  pollTimer: 0,
  feedOpen: false,
  /** @type {any[]} */
  feed: [],
  feedIndex: 0,
  feedSound: true,
};
let pendingRevealId = '';

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));

/**
 * @param {string} tag
 * @param {Record<string, any> | null} [props]
 * @param {(Node | string | null | undefined | false)[]} [children]
 */
function el(tag, props, children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'onclick') node.addEventListener('click', v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children || []) {
    if (c == null || c === false) continue;
    node.append(c);
  }
  return node;
}

/**
 * @param {string} path
 * @param {{ method?: string, body?: unknown }} [opts]
 */
async function api(path, opts = {}) {
  const res = await fetch(`${API}${path}`, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
    cache: 'no-store',
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    // non-JSON error body
  }
  if (!res.ok) {
    const err = new Error(data?.error || `http_${res.status}`);
    /** @type {any} */ (err).status = res.status;
    throw err;
  }
  return data;
}

/**
 * @param {string} url
 * @param {string} label
 * @param {string} [cls]
 */
function safeLink(url, label, cls) {
  let ok = false;
  try {
    const u = new URL(url);
    ok = u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    ok = false;
  }
  if (!ok) return el('span', { class: cls, text: label });
  const a = el('a', { class: cls, target: '_blank', rel: 'noopener noreferrer', text: label });
  a.setAttribute('href', url);
  return a;
}

/**
 * @param {string} iso
 */
function monthYear(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
}

/**
 * @param {number} n
 * @param {string} one
 * @param {string} many
 */
function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * @param {any} item
 */
function stageText(item) {
  if (item.status === 'error') return item.error || 'Could not check this video.';
  switch (item.stage) {
    case 'fetching':
      return 'Reading the post from TikTok';
    case 'reading':
      return 'Getting the captions';
    case 'checking':
      return 'Checking it against the web';
    case 'retrying':
      return `${item.error || 'Hit a snag.'} Trying again in a few minutes.`;
    case 'daily_limit':
      return `Today's limit of ${state.status?.today?.limit ?? ''} checks is used up. This one runs tomorrow.`;
    default:
      return 'Waiting its turn';
  }
}

/**
 * @param {any} item
 */
function itemLabel(item) {
  if (item.title) return item.title;
  const who = item.creatorHandle ? `@${item.creatorHandle}` : '';
  const what = item.descriptionSnippet || '';
  if (who && what) return `${who} — ${what}`;
  return who || what || item.url;
}

/* —— Cards —— */

/**
 * @param {any} item
 */
function checksBlock(item) {
  const checks = item.checks || {};
  const rows = [];
  for (const [key, passLabel, failLabel, unsureLabel] of CHECKS) {
    const c = checks[key];
    if (!c) continue;
    const mark = c.status === 'pass' ? '✓' : c.status === 'fail' ? '✕' : '?';
    const label = c.status === 'fail' ? failLabel : c.status === 'pass' ? passLabel : unsureLabel;
    rows.push(
      el('li', null, [
        el('span', { class: `checks__mark--${c.status}`, 'aria-hidden': 'true', text: mark }),
        el('span', null, [
          el('span', { class: 'checks__label', text: c.note ? `${label}. ` : label }),
          c.note ? document.createTextNode(c.note) : null,
        ]),
      ]),
    );
  }
  if (!rows.length) return null;
  const details = el('details', null, [el('summary', { text: 'The five checks' }), el('ul', { class: 'checks' }, rows)]);
  const sources = Array.isArray(item.sources) ? item.sources : [];
  if (sources.length) {
    details.append(
      el(
        'ul',
        { class: 'sources' },
        sources.map((/** @type {any} */ s) => el('li', null, [safeLink(s.url, s.title || s.url)])),
      ),
    );
  }
  return details;
}

/**
 * Projects this video is in, plus a way to file it in another one.
 * @param {any} item
 */
function projectRow(item) {
  const mine = new Set((item.projects || []).map((/** @type {{ id: number }} */ p) => p.id));
  const row = el('div', { class: 'card__projects' });
  for (const p of item.projects || []) {
    row.append(
      el('span', { class: 'card__project' }, [
        el('button', {
          class: 'card__project-name',
          type: 'button',
          text: p.name,
          onclick: () => chooseProject(p.id),
        }),
        el('button', {
          class: 'card__project-x',
          type: 'button',
          text: '×',
          'aria-label': `Remove from ${p.name}`,
          onclick: () => unassignProject(item, p.id),
        }),
      ]),
    );
  }

  const menu = el('div', { class: 'project-menu' });
  for (const p of state.projects) {
    if (mine.has(p.id)) continue;
    menu.append(
      el('button', {
        class: 'project-menu__item',
        type: 'button',
        text: p.name,
        onclick: () => assignProject(item, { projectId: p.id }),
      }),
    );
  }
  const input = el('input', {
    class: 'project-new__input',
    type: 'text',
    maxlength: '48',
    placeholder: 'New project',
    'aria-label': 'New project name',
  });
  const form = el('form', { class: 'project-menu__new' }, [
    input,
    el('button', { class: 'btn btn--primary', type: 'submit', text: 'Create' }),
  ]);
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    void assignProject(item, { name });
  });
  menu.append(form);
  row.append(el('details', { class: 'project-add' }, [el('summary', { text: 'Add to project' }), menu]));
  return row;
}

/**
 * @param {any} item
 * @param {'kept' | 'rejected'} view
 */
function card(item, view) {
  const thumb = el('a', {
    class: 'card__thumb',
    target: '_blank',
    rel: 'noopener noreferrer',
    'aria-label': 'Open on TikTok',
  });
  thumb.setAttribute('href', item.url);
  if (item.hasCover) {
    const img = el('img', { alt: '', loading: 'lazy', decoding: 'async' });
    img.setAttribute('src', `${API}/cover/${item.id}`);
    thumb.append(img);
  }

  const metaBits = [
    item.creatorHandle ? `@${item.creatorHandle}` : '',
    monthYear(item.postedAt),
    item.kind || '',
  ].filter(Boolean);

  const body = el('div', { class: 'card__body' });
  body.append(thumb);
  body.append(el('h3', { class: 'card__title', text: item.title || itemLabel(item) }));
  const meta = el('p', { class: 'card__meta', text: metaBits.join(' · ') });
  if (item.shelf === 'dated') meta.append(' ', el('span', { class: 'badge', text: 'May go stale' }));
  if (item.media === 'video' && !item.transcriptSource) {
    meta.append(' ', el('span', { class: 'badge', text: 'No captions' }));
  }
  if (item.media === 'photo') {
    const label = item.photoKind === 'article' ? 'Article' : 'Photo album';
    const count = Number(item.photoCount) || 0;
    meta.append(' ', el('span', { class: 'badge', text: count > 1 ? `${label} · ${count} photos` : label }));
  }
  body.append(meta);
  if (item.media === 'photo' && item.photoKind === 'article' && item.photoTitle) {
    body.append(el('p', { class: 'card__photo-title', text: item.photoTitle }));
  }

  if (view === 'rejected') {
    const byYou = item.decidedBy === 'you' && item.modelVerdict === 'keep';
    const text = byYou
      ? `You removed this.${item.userNote ? ` ${item.userNote}` : ''}`
      : item.reason || 'Rejected.';
    body.append(el('p', { class: 'card__reason', text }));
    if (!byYou && item.betterAlternative) {
      body.append(el('p', { class: 'card__line' }, [el('b', { text: 'Use instead: ' }), item.betterAlternative]));
    }
  } else if (item.decidedBy === 'you' && item.modelVerdict === 'reject') {
    body.append(
      el('p', { class: 'card__reason card__reason--override', text: `You kept this. The check said: ${item.reason}` }),
    );
  }

  if (item.summary) body.append(el('p', { class: 'card__summary', text: item.summary }));
  if (view === 'kept' && item.useWhen) {
    body.append(el('p', { class: 'card__when' }, [el('b', { text: 'Reach for it ' }), lowerFirst(item.useWhen)]));
  }
  if (view === 'kept' && Array.isArray(item.steps) && item.steps.length) {
    body.append(
      el('details', null, [
        el('summary', { text: `Steps (${item.steps.length})` }),
        el(
          'ol',
          null,
          item.steps.map((/** @type {string} */ s) => el('li', { text: s })),
        ),
      ]),
    );
  }
  if (view === 'kept' && Array.isArray(item.namedThings) && item.namedThings.length) {
    body.append(el('p', { class: 'card__line' }, [el('b', { text: 'Names: ' }), item.namedThings.join(', ')]));
  }

  if (Array.isArray(item.topics) && item.topics.length) {
    body.append(
      el(
        'div',
        { class: 'card__chips' },
        item.topics.map((/** @type {string} */ t) =>
          el('button', {
            class: 'chip chip--small',
            type: 'button',
            text: t,
            'aria-pressed': String(state.selectedTopics.includes(t)),
            title: `Toggle filter for ${t}`,
            onclick: () => toggleTopic(t, true),
          }),
        ),
      ),
    );
  }

  const checks = checksBlock(item);
  if (checks) body.append(checks);

  body.append(projectRow(item));

  const actions = el('div', { class: 'card__actions' });
  const buttons = el('div', { class: 'card__buttons' });
  actions.append(safeLink(item.url, 'Open on TikTok', 'card__open'));
  if (view === 'kept') {
    buttons.append(
      el('button', { class: 'btn btn--quiet', type: 'button', text: 'Check again', onclick: () => recheck(item) }),
      el('button', { class: 'btn', type: 'button', text: 'Remove', onclick: () => decide(item, 'reject') }),
    );
  } else {
    buttons.append(
      el('button', { class: 'btn btn--quiet', type: 'button', text: 'Delete', onclick: () => remove(item) }),
      el('button', { class: 'btn btn--quiet', type: 'button', text: 'Check again', onclick: () => recheck(item) }),
      el('button', { class: 'btn', type: 'button', text: 'Keep anyway', onclick: () => decide(item, 'keep') }),
    );
  }
  actions.append(buttons);

  const article = el('article', { class: 'card', 'data-id': String(item.id) }, [body, actions]);
  return article;
}

/**
 * @param {string} s
 */
function lowerFirst(s) {
  const t = String(s || '').trim();
  return t ? t[0].toLowerCase() + t.slice(1) : t;
}

/* —— Rendering —— */

function renderTabs() {
  const kept = state.tab === 'kept';
  $('tab-kept').setAttribute('aria-selected', String(kept));
  $('tab-rejected').setAttribute('aria-selected', String(!kept));
  $('panel-kept').hidden = !kept;
  $('panel-rejected').hidden = kept;
  const c = state.status?.counts;
  $('count-kept').textContent = c ? String(c.kept) : '';
  $('count-rejected').textContent = c ? String(c.rejected) : '';
}

function renderFolders() {
  const doors = $('folder-doors');
  if (!doors) return;
  doors.replaceChildren();
  for (const folder of state.folders) {
    doors.append(
      el(
        'button',
        {
          class: 'door',
          type: 'button',
          'aria-pressed': String(state.folder === folder.id),
          onclick: () => chooseFolder(folder.id),
        },
        [
          el('span', { class: 'door__name', text: folder.name }),
          el('span', { class: 'door__count', text: plural(folder.count, 'video', 'videos') }),
          el('span', { class: 'door__line', text: folder.opens }),
        ],
      ),
    );
  }
}

function renderProjects() {
  const box = $('projects');
  const active = document.activeElement;
  const typing = active instanceof HTMLInputElement && box.contains(active);
  const draft = typing ? active.value : '';
  box.replaceChildren();
  for (const p of state.projects) {
    box.append(
      el(
        'button',
        {
          class: 'chip',
          type: 'button',
          'aria-pressed': String(p.id === state.projectId),
          onclick: () => chooseProject(p.id === state.projectId ? 0 : p.id),
        },
        [p.name, el('span', { class: 'chip__count', text: String(p.count) })],
      ),
    );
  }
  const input = el('input', {
    class: 'project-new__input',
    type: 'text',
    maxlength: '48',
    placeholder: 'New project',
    'aria-label': 'New project name',
  });
  const form = el('form', { class: 'project-new' }, [
    input,
    el('button', { class: 'btn btn--quiet', type: 'submit', text: 'Create' }),
  ]);
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    void createNamedProject(input);
  });
  box.append(form);
  if (typing) {
    input.value = draft;
    input.focus();
  }
}

function renderTopics() {
  const box = $('topics');
  box.replaceChildren();
  const q = state.q.trim().toLowerCase();
  const selected = new Set(state.selectedTopics);
  const shown = state.topics.filter((t) => !q || t.topic.includes(q) || selected.has(t.topic));
  const folder = state.folders.find((f) => f.id === state.folder);
  box.setAttribute('aria-label', folder ? `Tags in ${folder.name}` : 'Topics');
  // Tags belong to the folder that was pressed. Keep them hidden until then.
  box.hidden = !folder || shown.length === 0;
  for (const t of shown.slice(0, 80)) {
    box.append(
      el(
        'button',
        {
          class: 'chip',
          type: 'button',
          'aria-pressed': String(selected.has(t.topic)),
          onclick: () => toggleTopic(t.topic),
        },
        [t.topic, el('span', { class: 'chip__count', text: String(t.count) })],
      ),
    );
  }
}

function renderKept() {
  const heading = $('kept-heading');
  heading.replaceChildren();
  const project = state.projects.find((p) => p.id === state.projectId);
  const folder = state.folders.find((f) => f.id === state.folder);
  const hasTags = state.selectedTopics.length > 0;
  const filtered = Boolean(project || folder || hasTags || state.q.trim());
  const canWatch = state.kept.length > 0;
  heading.hidden = !filtered && !canWatch;
  const lead = el('span', { class: 'list-heading__lead' });
  if (project || folder || hasTags) {
    const label = [project?.name, folder?.name, state.selectedTopics.join(', ')].filter(Boolean).join(' · ');
    lead.append(el('strong', { text: label }), ` · ${plural(state.keptTotal, 'video', 'videos')}`);
    lead.append(
      ' ',
      el('button', {
        class: 'linkish',
        type: 'button',
        text: 'Show all',
        onclick: () => clearFilters(),
      }),
    );
  } else if (state.q.trim()) {
    lead.append(`${plural(state.keptTotal, 'video', 'videos')} matching “${state.q.trim()}”`);
  } else if (canWatch) {
    lead.append(plural(state.keptTotal, 'video', 'videos'));
  }
  if (filtered || canWatch) heading.append(lead);
  syncFloatingWatch(canWatch && state.tab === 'kept');

  const list = $('kept-list');
  list.replaceChildren();
  if (!state.kept.length) {
    list.append(
      el('p', {
        class: 'empty',
        text: state.projectId && !folder && !hasTags && !state.q.trim()
          ? 'Nothing in this project yet.'
          : filtered
            ? 'Nothing in the library matches that.'
            : 'Nothing here yet. Share a TikTok to Library from your phone, or tap Add.',
      }),
    );
    return;
  }
  for (const item of state.kept) list.append(card(item, 'kept'));
  if (state.kept.length < state.keptTotal) {
    list.append(el('button', { class: 'btn', type: 'button', text: 'Show more', onclick: () => loadKept(true) }));
  }
}

function renderRejected() {
  const list = $('rejected-list');
  list.replaceChildren();
  if (!state.rejected.length) {
    list.append(el('p', { class: 'empty', text: 'Nothing has been rejected.' }));
    return;
  }
  for (const item of state.rejected) list.append(card(item, 'rejected'));
  if (state.rejected.length < state.rejectedTotal) {
    list.append(el('button', { class: 'btn', type: 'button', text: 'Show more', onclick: () => loadRejected(true) }));
  }
}

function renderPending() {
  const section = $('pending');
  const list = $('pending-list');
  list.replaceChildren();
  section.hidden = state.pending.length === 0;
  for (const item of state.pending) {
    const failed = item.status === 'error';
    const row = el('div', { class: `pending__row${failed ? ' pending__row--error' : ''}` }, [
      failed ? null : el('span', { class: 'spinner', 'aria-hidden': 'true' }),
      el('div', { class: 'pending__text' }, [
        el('div', { class: 'pending__what', text: itemLabel(item) }),
        el('div', { class: 'pending__stage', text: stageText(item) }),
      ]),
    ]);
    if (failed) {
      row.append(
        el('div', { class: 'pending__actions' }, [
          el('button', { class: 'btn', type: 'button', text: 'Try again', onclick: () => recheck(item) }),
          el('button', { class: 'btn btn--quiet', type: 'button', text: 'Remove', onclick: () => remove(item, true) }),
        ]),
      );
    }
    list.append(row);
  }
}

function renderStatus() {
  const line = $('status-line');
  const s = state.status;
  if (!s) {
    line.textContent = '';
    return;
  }
  line.classList.toggle('status-line--bad', !s.configured);
  if (!s.configured) {
    line.textContent =
      "This server has no model key (ANTHROPIC_API_KEY), so shared videos can't be checked yet.";
    return;
  }
  const bits = [
    `Checked by ${s.model} with web search`,
    `${s.today.checks} of ${s.today.limit} checks used today`,
  ];
  if (s.month.checks) {
    bits.push(
      s.month.costIsComplete
        ? `about $${Number(s.month.costUsd).toFixed(2)} this month`
        : `${plural(s.month.checks, 'check', 'checks')} this month`,
    );
  }
  line.textContent = bits.join(' · ');
}

function renderNotice() {
  const box = $('notice');
  const item = state.watched;
  box.replaceChildren();
  box.className = 'notice';
  if (!item) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const dismiss = el('button', {
    class: 'btn btn--quiet',
    type: 'button',
    text: 'Dismiss',
    onclick: () => {
      state.watched = null;
      state.watchId = null;
      renderNotice();
    },
  });

  if (item.status === 'kept') {
    box.classList.add('notice--kept');
    const where = item.topics?.length ? `Filed under ${item.topics.join(', ')}.` : '';
    const overruled = item.decidedBy === 'you' && item.modelVerdict === 'reject';
    const because = overruled ? `You kept this. The check said: ${item.reason}` : item.reason;
    box.append(
      el('p', {
        class: 'notice__head',
        text: item.alreadyInLibrary ? `Already in your library: ${item.title}` : `Kept: ${item.title}`,
      }),
      el('p', { class: 'notice__body', text: [because, where].filter(Boolean).join(' ') }),
      el('div', { class: 'notice__actions' }, [dismiss]),
    );
  } else if (item.status === 'rejected') {
    box.classList.add('notice--rejected');
    box.append(
      el('p', {
        class: 'notice__head',
        text: item.alreadyInLibrary ? `Already rejected: ${item.title}` : `Rejected: ${item.title}`,
      }),
      el('p', { class: 'notice__body', text: item.reason }),
      el('div', { class: 'notice__actions' }, [
        el('button', { class: 'btn', type: 'button', text: 'Keep anyway', onclick: () => decide(item, 'keep') }),
        dismiss,
      ]),
    );
  } else if (item.status === 'error') {
    box.classList.add('notice--error');
    box.append(
      el('p', { class: 'notice__head', text: "Couldn't check that video" }),
      el('p', { class: 'notice__body', text: item.error || '' }),
      el('div', { class: 'notice__actions' }, [
        el('button', { class: 'btn', type: 'button', text: 'Try again', onclick: () => recheck(item) }),
        dismiss,
      ]),
    );
  } else {
    box.append(
      el('p', { class: 'notice__head', text: 'Got it. Checking this video now.' }),
      el('p', {
        class: 'notice__body',
        text: `${stageText(item).replace(/[.!?]$/, '')}. You can leave; the result will be here.`,
      }),
    );
  }
}

/* —— Loading —— */

async function loadStatus() {
  state.status = await api('/status');
  renderTabs();
  renderStatus();
}

async function loadTopics() {
  const qs = state.folder ? `?folder=${encodeURIComponent(state.folder)}` : '';
  const data = await api(`/topics${qs}`);
  state.topics = data.topics || [];
  if (Array.isArray(data.folders) && data.folders.length) {
    state.folders = data.folders;
    renderFolders();
  }
  const available = new Set(state.topics.map((t) => t.topic));
  state.selectedTopics = state.selectedTopics.filter((t) => available.has(t));
  renderTopics();
}

async function loadProjects() {
  state.projects = (await api('/projects')).projects || [];
  if (state.projectId && !state.projects.some((p) => p.id === state.projectId)) state.projectId = 0;
  renderProjects();
}

/**
 * @param {boolean} [more]
 */
async function loadKept(more = false) {
  const params = new URLSearchParams({ status: 'kept', limit: String(PAGE_SIZE) });
  if (state.folder) params.set('folder', state.folder);
  for (const t of state.selectedTopics) params.append('topic', t);
  if (state.projectId) params.set('project', String(state.projectId));
  if (state.q.trim()) params.set('q', state.q.trim());
  if (more) params.set('offset', String(state.kept.length));
  const data = await api(`/items?${params}`);
  state.kept = more ? state.kept.concat(data.items) : data.items;
  state.keptTotal = data.total;
  renderKept();
}

/**
 * @param {boolean} [more]
 */
async function loadRejected(more = false) {
  const params = new URLSearchParams({ status: 'rejected', limit: String(PAGE_SIZE) });
  if (more) params.set('offset', String(state.rejected.length));
  const data = await api(`/items?${params}`);
  state.rejected = more ? state.rejected.concat(data.items) : data.items;
  state.rejectedTotal = data.total;
  renderRejected();
}

async function loadPending() {
  const before = state.pending.map((i) => `${i.id}:${i.status}`).join(',');
  const data = await api('/items?status=pending&limit=50');
  state.pending = data.items;
  renderPending();
  return before !== state.pending.map((i) => `${i.id}:${i.status}`).join(',');
}

async function loadWatched() {
  if (!state.watchId) return;
  try {
    state.watched = (await api(`/items/${state.watchId}`)).item;
  } catch {
    state.watched = null;
    state.watchId = null;
  }
  renderNotice();
}

async function refreshAll() {
  await Promise.all([loadStatus(), loadTopics(), loadProjects(), loadPending(), loadWatched()]);
  await Promise.all([loadKept(), loadRejected()]);
  schedulePoll();
}

function isBusy() {
  const active = state.pending.some((i) => i.status === 'queued' || i.status === 'processing');
  const watching = state.watched && (state.watched.status === 'queued' || state.watched.status === 'processing');
  return active || Boolean(watching);
}

/** While something is being checked, look again every few seconds; stop when the queue is idle. */
function schedulePoll() {
  window.clearTimeout(state.pollTimer);
  if (!isBusy() || document.hidden) return;
  state.pollTimer = window.setTimeout(async () => {
    try {
      const changed = await loadPending();
      await loadWatched();
      if (changed) {
        await Promise.all([loadStatus(), loadTopics(), loadProjects()]);
        await Promise.all([loadKept(), loadRejected()]);
      }
    } catch {
      // transient — try again on the next tick
    }
    schedulePoll();
  }, 3000);
}

/* —— Actions —— */

/**
 * @param {string} topic
 */
/**
 * @param {number} id
 */
function chooseProject(id) {
  state.projectId = id;
  if (state.tab !== 'kept') {
    state.tab = 'kept';
    renderTabs();
  }
  renderProjects();
  void loadKept();
  if (id) $('kept-heading').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

/**
 * @param {HTMLInputElement} input
 */
async function createNamedProject(input) {
  const name = input.value.trim();
  if (!name) return;
  try {
    const data = await api('/projects', { method: 'POST', body: { name } });
    input.value = '';
    state.projectId = data.project.id;
    if (state.tab !== 'kept') {
      state.tab = 'kept';
      renderTabs();
    }
  } catch {
    window.alert("Couldn't create that project. Try again.");
    return;
  }
  await refreshAll();
}

/**
 * @param {any} item
 * @param {{ projectId?: number, name?: string }} body
 */
async function assignProject(item, body) {
  try {
    await api(`/items/${item.id}/projects`, { method: 'POST', body });
  } catch {
    window.alert("That didn't save. Try again.");
    return;
  }
  await refreshAll();
}

/**
 * @param {any} item
 * @param {number} projectId
 */
async function unassignProject(item, projectId) {
  try {
    await api(`/items/${item.id}/projects/${projectId}`, { method: 'DELETE' });
  } catch {
    window.alert("That didn't save. Try again.");
    return;
  }
  await refreshAll();
}

/**
 * @param {string} folderId
 */
function chooseFolder(folderId) {
  state.folder = state.folder === folderId ? '' : folderId;
  state.selectedTopics = [];
  if (state.tab !== 'kept') {
    state.tab = 'kept';
    renderTabs();
  }
  renderFolders();
  void Promise.all([loadTopics(), loadKept()]);
}

/**
 * @param {string} topic
 * @param {boolean} [scrollToResults]
 */
function toggleTopic(topic, scrollToResults = false) {
  if (!topic) {
    state.selectedTopics = [];
  } else if (state.selectedTopics.includes(topic)) {
    state.selectedTopics = state.selectedTopics.filter((t) => t !== topic);
  } else {
    state.selectedTopics = [...state.selectedTopics, topic];
  }
  if (state.tab !== 'kept') {
    state.tab = 'kept';
    renderTabs();
  }
  renderTopics();
  void loadKept();
  if (scrollToResults && state.selectedTopics.length) {
    $('kept-heading').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

function clearFilters() {
  state.projectId = 0;
  state.folder = '';
  state.selectedTopics = [];
  state.q = '';
  /** @type {HTMLInputElement} */ ($('search')).value = '';
  renderProjects();
  renderFolders();
  void Promise.all([loadTopics(), loadKept()]);
}

/**
 * @param {any} item
 * @param {'keep' | 'reject'} decision
 */
async function decide(item, decision) {
  try {
    await api(`/items/${item.id}/decision`, { method: 'POST', body: { decision } });
  } catch {
    window.alert("That didn't save. Try again.");
    return;
  }
  await refreshAll();
}

/**
 * @param {any} item
 */
async function recheck(item) {
  try {
    await api(`/items/${item.id}/recheck`, { method: 'POST' });
  } catch (e) {
    if (/** @type {any} */ (e).status !== 409) window.alert("Couldn't start the check. Try again.");
  }
  await refreshAll();
}

/**
 * @param {any} item
 * @param {boolean} [skipConfirm]
 */
async function remove(item, skipConfirm = false) {
  if (!skipConfirm && !window.confirm('Delete this video from the list for good?')) return;
  try {
    await api(`/items/${item.id}`, { method: 'DELETE' });
  } catch {
    window.alert("That didn't delete. Try again.");
    return;
  }
  if (state.watchId === item.id) {
    state.watchId = null;
    state.watched = null;
  }
  await refreshAll();
}

/**
 * @param {string} text
 * @param {boolean} [bad]
 */
function setAddMessage(text, bad = false) {
  const msg = $('add-msg');
  msg.textContent = text;
  msg.classList.toggle('add__msg--bad', bad);
}

/**
 * @param {boolean} open
 */
function setAddOpen(open) {
  const pop = $('add-pop');
  const btn = $('add-open');
  pop.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  if (open) $('add-url').focus();
}

async function onAdd(/** @type {Event} */ ev) {
  ev.preventDefault();
  const input = /** @type {HTMLInputElement} */ ($('add-url'));
  const url = input.value.trim();
  if (!url) return;
  setAddMessage('Checking it. You can keep using this page.');
  try {
    const data = await api('/items', {
      method: 'POST',
      body: state.projectId ? { url, projectId: state.projectId } : { url },
    });
    input.value = '';
    setAddMessage('');
    setAddOpen(false);
    state.watchId = data.item.id;
    await refreshAll();
  } catch (e) {
    const code = String(/** @type {any} */ (e).message || '');
    setAddMessage(
      code === 'no_link' || code === 'not_a_post'
        ? "That isn't a link to a TikTok video. Use Share → Copy link on the video."
        : "Couldn't add that. Try again.",
      true,
    );
  }
}

function readShareParams() {
  const params = new URLSearchParams(window.location.search);
  const added = params.get('added');
  const shareError = params.get('share_error');
  if (added && /^\d{1,12}$/.test(added)) {
    state.watchId = Number(added);
    const box = $('notice');
    box.hidden = false;
    box.className = 'notice';
    box.replaceChildren(
      el('p', { class: 'notice__head', text: 'Checking this video' }),
      el('p', { class: 'notice__body', text: 'It runs in the background. You can leave this page.' }),
    );
  }
  if (shareError) {
    setAddOpen(true);
    setAddMessage(
      shareError === 'not_a_post'
        ? "That TikTok link wasn't a video or photo post."
        : "That share didn't include a TikTok link. Share a video from the TikTok app.",
      true,
    );
  }
  // Drop the query so a reload doesn't replay the share result.
  if (added || shareError) window.history.replaceState(null, '', window.location.pathname);
}

/**
 * @param {any} item
 */
function feedTags(item) {
  const topics = Array.isArray(item.topics) ? item.topics.map((/** @type {unknown} */ t) => String(t || '').trim()).filter(Boolean) : [];
  if (topics.length) return topics.slice(0, 8);
  const tags = Array.isArray(item.hashtags) ? item.hashtags : [];
  return tags
    .map((/** @type {unknown} */ t) => String(t || '').trim())
    .filter(Boolean)
    .slice(0, 8)
    .map((/** @type {string} */ t) => (t.startsWith('#') ? t : `#${t}`));
}

/**
 * @param {any} item
 */
function feedText(item) {
  const description = String(item.description || item.descriptionSnippet || '').trim();
  if (description) return description;
  return [item.title, item.summary].filter(Boolean).join('\n');
}

/**
 * @param {any} item
 */
function feedCaption(item) {
  const who = item.creatorHandle ? `@${item.creatorHandle}` : String(item.creatorName || '').trim();
  const text = feedText(item);
  const tags = feedTags(item);
  const textEl = text ? el('p', { class: 'feed__text is-clamped', text }) : null;
  const more = el('button', {
    class: 'feed__more',
    type: 'button',
    text: 'more',
    'aria-expanded': 'false',
    hidden: true,
  });
  const tagsEl = tags.length
    ? el(
        'div',
        { class: 'feed__tags' },
        tags.map((/** @type {string} */ tag) => el('span', { class: 'feed__tag', text: tag })),
      )
    : null;
  const photoTitle =
    item.media === 'photo' && item.photoTitle
      ? el('p', { class: 'feed__photo-title', text: item.photoTitle })
      : null;
  const caption = el('div', { class: 'feed__caption is-collapsed' }, [
    who ? el('p', { class: 'feed__who', text: who }) : null,
    photoTitle,
    textEl,
    more,
    tagsEl,
  ]);

  more.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const expanded = caption.classList.toggle('is-expanded');
    caption.classList.toggle('is-collapsed', !expanded);
    textEl?.classList.toggle('is-clamped', !expanded);
    more.textContent = expanded ? 'less' : 'more';
    more.setAttribute('aria-expanded', String(expanded));
  });

  if (textEl) {
    requestAnimationFrame(() => {
      const overflows = textEl.scrollHeight > textEl.clientHeight + 1 || text.length > 90 || text.includes('\n');
      const longTags = Boolean(tagsEl) && text.length + tags.join(' ').length > 110;
      if (overflows || longTags || text.split('\n').length > 2) more.hidden = false;
      else caption.classList.remove('is-collapsed');
    });
  } else if (tagsEl && tags.join(' ').length > 80) {
    more.hidden = false;
  } else {
    caption.classList.remove('is-collapsed');
  }
  return caption;
}

/** Floating Watch control that stays in the corner while the list scrolls. */
function syncFloatingWatch(show) {
  let btn = document.getElementById('floating-watch');
  if (!show || state.feedOpen) {
    btn?.remove();
    return;
  }
  if (btn) return;
  btn = el('button', {
    id: 'floating-watch',
    class: 'btn btn--primary floating-watch',
    type: 'button',
    text: 'Watch',
    onclick: () => openFeed(),
  });
  document.body.append(btn);
}

/**
 * The library card that is most visible on screen, so Watch opens that video.
 * @returns {string}
 */
function visibleListVideoId() {
  const cards = [...document.querySelectorAll('#kept-list .card[data-id]')];
  const vh = window.innerHeight || document.documentElement.clientHeight;
  let bestId = '';
  let bestVisible = 0;
  for (const card of cards) {
    const rect = card.getBoundingClientRect();
    const visible = Math.min(rect.bottom, vh) - Math.max(rect.top, 0);
    if (visible > bestVisible) {
      bestVisible = visible;
      bestId = card.getAttribute('data-id') || '';
    }
  }
  return bestId;
}

/**
 * Scroll the list so the video that was on screen in Watch is on screen again.
 * @param {string} id
 */
async function revealListVideo(id) {
  if (!id) return;
  for (let i = 0; i < 20; i += 1) {
    if (document.querySelector(`#kept-list .card[data-id="${CSS.escape(id)}"]`)) break;
    if (state.kept.length >= state.keptTotal) break;
    const before = state.kept.length;
    await loadKept(true);
    if (state.kept.length === before) break;
  }
  const card = document.querySelector(`#kept-list .card[data-id="${CSS.escape(id)}"]`);
  card?.scrollIntoView({ block: 'center', behavior: 'auto' });
}

/**
 * @param {HTMLVideoElement} video
 */
function onFeedTap(video) {
  if (!state.feedSound || video.muted) {
    state.feedSound = true;
    for (const node of document.querySelectorAll('#feed video')) {
      /** @type {HTMLVideoElement} */ (node).muted = false;
    }
    void video.play().catch(() => {});
    return;
  }
  if (video.paused) void video.play().catch(() => {});
  else video.pause();
}

/**
 * @param {HTMLVideoElement} video
 * @param {number} index
 */
function playFeedVideo(video, index) {
  video.muted = !state.feedSound;
  const attempt = video.play();
  attempt?.catch((err) => {
    if (err?.name === 'AbortError' || index !== state.feedIndex) return;
    state.feedSound = false;
    video.muted = true;
    void video.play().catch(() => {});
  });
}

function syncFeedPlayback() {
  const scroller = document.getElementById('feed-scroller');
  if (!scroller) return;
  [...scroller.children].forEach((slide, i) => {
    const video = slide.querySelector('video');
    if (!(video instanceof HTMLVideoElement)) return;
    const near = Math.abs(i - state.feedIndex) <= 1;
    if (!near) {
      video.pause();
      if (video.getAttribute('src')) {
        video.removeAttribute('src');
        video.load();
      }
      return;
    }
    const src = video.dataset.src || '';
    if (src && video.getAttribute('src') !== src) video.src = src;
    if (i === state.feedIndex) playFeedVideo(video, i);
    else video.pause();
  });
}

function onFeedScroll() {
  const scroller = document.getElementById('feed-scroller');
  if (!scroller || !state.feed.length) return;
  const h = scroller.clientHeight || 1;
  const i = Math.max(0, Math.min(state.feed.length - 1, Math.round(scroller.scrollTop / h)));
  if (i === state.feedIndex) return;
  state.feedIndex = i;
  syncFeedPlayback();
}

/**
 * @param {number} delta
 */
function scrollFeed(delta) {
  const scroller = document.getElementById('feed-scroller');
  if (!scroller) return;
  const next = Math.max(0, Math.min(state.feed.length - 1, state.feedIndex + delta));
  scroller.scrollTo({ top: next * scroller.clientHeight, behavior: 'smooth' });
}

/**
 * @param {KeyboardEvent} ev
 */
function onFeedKey(ev) {
  if (!state.feedOpen) return;
  if (ev.key === 'Escape') {
    ev.preventDefault();
    closeFeed(false);
    return;
  }
  const scroller = document.getElementById('feed-scroller');
  if (!scroller) return;
  if (ev.key === 'ArrowDown' || ev.key === 'PageDown') {
    ev.preventDefault();
    scrollFeed(1);
  } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
    const track = scroller.children[state.feedIndex]?.querySelector('.feed__photos');
    const slides = track ? track.querySelectorAll('.feed__photo-slide') : [];
    if (track && slides.length > 1) {
      ev.preventDefault();
      const width = track.clientWidth || 1;
      const current = Math.round(track.scrollLeft / width);
      const next = Math.max(0, Math.min(slides.length - 1, current + (ev.key === 'ArrowRight' ? 1 : -1)));
      track.scrollTo({ left: next * width, behavior: 'smooth' });
    }
  } else if (ev.key === 'ArrowUp' || ev.key === 'PageUp') {
    ev.preventDefault();
    scrollFeed(-1);
  } else if (ev.key === ' ') {
    const video = scroller.children[state.feedIndex]?.querySelector('video');
    if (video instanceof HTMLVideoElement) {
      ev.preventDefault();
      onFeedTap(video);
    }
  }
}

/**
 * Sideways photo carousel for a TikTok photo album or article.
 * @param {any} item
 * @param {HTMLElement} stage
 */
function addPhotoCarousel(item, stage) {
  stage.classList.add('is-photo');
  const track = el('div', {
    class: 'feed__photos',
    tabindex: '0',
    role: 'region',
    'aria-label': item.photoKind === 'article' ? 'Article photos' : 'Photo album',
  });
  const counter = el('div', { class: 'feed__photo-count', hidden: true });
  const dots = el('div', { class: 'feed__photo-dots', 'aria-hidden': 'true' });
  const prev = el('button', { class: 'feed__photo-nav feed__photo-nav--prev', type: 'button', 'aria-label': 'Previous photo', text: '‹', hidden: true });
  const next = el('button', { class: 'feed__photo-nav feed__photo-nav--next', type: 'button', 'aria-label': 'Next photo', text: '›', hidden: true });
  stage.append(track, counter, dots, prev, next);

  let index = 0;
  let total = 0;

  const show = (i, smooth = true) => {
    if (!total) return;
    index = Math.max(0, Math.min(total - 1, i));
    track.scrollTo({ left: index * track.clientWidth, behavior: smooth ? 'smooth' : 'auto' });
    paint();
  };
  const paint = () => {
    counter.textContent = `${index + 1} / ${total}`;
    counter.hidden = total < 2;
    prev.hidden = total < 2 || index === 0;
    next.hidden = total < 2 || index === total - 1;
    [...dots.children].forEach((dot, i) => dot.classList.toggle('is-active', i === index));
  };

  track.addEventListener('scroll', () => {
    if (!total) return;
    const width = track.clientWidth || 1;
    const nextIndex = Math.max(0, Math.min(total - 1, Math.round(track.scrollLeft / width)));
    if (nextIndex === index) return;
    index = nextIndex;
    paint();
  }, { passive: true });
  prev.addEventListener('click', (ev) => {
    ev.stopPropagation();
    show(index - 1);
  });
  next.addEventListener('click', (ev) => {
    ev.stopPropagation();
    show(index + 1);
  });
  track.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowLeft') {
      ev.preventDefault();
      ev.stopPropagation();
      show(index - 1);
    } else if (ev.key === 'ArrowRight') {
      ev.preventDefault();
      ev.stopPropagation();
      show(index + 1);
    }
  });
  track.addEventListener('click', (ev) => ev.stopPropagation());

  fetch(`${API}/photos/${item.id}`, { credentials: 'same-origin', cache: 'no-store' })
    .then(async (res) => {
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message || 'photos');
      return data;
    })
    .then((data) => {
      const slides = Array.isArray(data?.slides) ? data.slides : [];
      if (!slides.length) throw new Error('no slides');
      total = slides.length;
      track.replaceChildren(
        ...slides.map((src, i) => {
          const img = el('img', {
            class: 'feed__photo',
            alt: `${item.photoKind === 'article' ? 'Article' : 'Photo album'} image ${i + 1} of ${slides.length}`,
            loading: i === 0 ? 'eager' : 'lazy',
            decoding: 'async',
            draggable: 'false',
          });
          img.setAttribute('src', String(src));
          return el('div', { class: 'feed__photo-slide' }, [img]);
        }),
      );
      dots.replaceChildren(
        ...slides.map(() => el('span', { class: 'feed__photo-dot' })),
      );
      if (data?.title) {
        item.photoTitle = data.title;
        item.photoKind = data.kind || item.photoKind;
        const caption = stage.querySelector('.feed__caption');
        if (caption && !caption.querySelector('.feed__photo-title')) {
          const titleEl = el('p', { class: 'feed__photo-title', text: data.title });
          const who = caption.querySelector('.feed__who');
          if (who) who.after(titleEl);
          else caption.prepend(titleEl);
        }
      }
      stage.classList.add('has-photos');
      paint();
    })
    .catch(() => {
      stage.classList.add('is-photo-missing');
      if (!stage.querySelector('.feed__miss')) {
        stage.querySelector('.feed__caption')?.append(
          el('p', { class: 'feed__miss', text: "Couldn't load the photos for this post." }),
        );
      }
    });
}

/**
 * @param {any} item
 */
function feedSlide(item) {
  const stage = el('div', { class: 'feed__stage' });
  const playable = item.media !== 'photo' && item.videoId;
  if (item.hasCover) {
    const img = el('img', { class: 'feed__still', alt: '' });
    img.setAttribute('src', `${API}/cover/${item.id}`);
    stage.append(img);
  }
  if (item.media === 'photo') addPhotoCarousel(item, stage);
  if (playable) {
    const video = /** @type {HTMLVideoElement} */ (
      el('video', { class: 'feed__video', playsinline: true, loop: true, preload: 'none' })
    );
    video.dataset.src = `${API}/media/${item.id}`;
    video.disablePictureInPicture = true;
    let started = false;
    video.addEventListener('play', () => {
      started = true;
      stage.classList.remove('is-paused');
    });
    video.addEventListener('pause', () => {
      if (started && !video.ended) stage.classList.add('is-paused');
    });
    video.addEventListener('error', () => {
      if (stage.querySelector('.feed__miss')) return;
      stage.classList.add('is-broken');
      stage.querySelector('.feed__caption')?.append(el('p', { class: 'feed__miss', text: "Couldn't play this video." }));
    });
    stage.append(video, el('div', { class: 'feed__paused', 'aria-hidden': 'true', text: '▶' }));
  }
  stage.append(feedCaption(item));
  stage.addEventListener('click', (ev) => {
    const target = /** @type {Element} */ (ev.target);
    if (target?.closest?.('.feed__caption')) return;
    const video = stage.querySelector('video');
    if (video instanceof HTMLVideoElement) onFeedTap(video);
  });
  return el('section', { class: 'feed__slide', 'data-id': String(item.id), 'aria-label': itemLabel(item) }, [stage]);
}

function renderFeed() {
  document.getElementById('feed')?.remove();
  const scroller = el('div', { id: 'feed-scroller', class: 'feed__scroller' });
  for (const item of state.feed) scroller.append(feedSlide(item));
  scroller.addEventListener('scroll', onFeedScroll, { passive: true });
  const root = el(
    'div',
    { id: 'feed', class: 'feed', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Watch' },
    [
      el('button', {
        class: 'feed__close',
        type: 'button',
        'aria-label': 'Close',
        text: '×',
        onclick: () => closeFeed(false),
      }),
      scroller,
    ],
  );
  document.body.classList.add('feed-open');
  document.body.append(root);
  document.getElementById('feed')?.querySelector('button')?.focus();
}

/**
 * @param {boolean} [fromPop]
 */
function closeFeed(fromPop = false) {
  if (!state.feedOpen) return;
  const current = state.feed[state.feedIndex];
  const currentId = current ? String(current.id) : '';
  state.feedOpen = false;
  state.feed = [];
  document.getElementById('feed')?.remove();
  document.body.classList.remove('feed-open');
  document.removeEventListener('keydown', onFeedKey);
  syncFloatingWatch(state.kept.length > 0 && state.tab === 'kept');
  if (!fromPop && history.state?.libraryFeed) {
    pendingRevealId = currentId;
    history.back();
    return;
  }
  void revealListVideo(currentId);
}

function openFeed() {
  if (!state.kept.length || state.feedOpen) return;
  const visibleId = visibleListVideoId();
  state.feedOpen = true;
  state.feed = state.kept.map((item) => ({ ...item }));
  const start = visibleId ? state.feed.findIndex((item) => String(item.id) === visibleId) : 0;
  state.feedIndex = start >= 0 ? start : 0;
  state.feedSound = true;
  history.pushState({ libraryFeed: 1 }, '');
  document.getElementById('floating-watch')?.remove();
  renderFeed();
  const scroller = document.getElementById('feed-scroller');
  if (scroller && state.feedIndex > 0) {
    scroller.scrollTop = state.feedIndex * (scroller.clientHeight || window.innerHeight);
  }
  document.addEventListener('keydown', onFeedKey);
  syncFeedPlayback();
  void fillFeed();
}

async function fillFeed() {
  if (!state.feedOpen || state.kept.length >= state.keptTotal) return;
  const params = new URLSearchParams({ status: 'kept', limit: '500' });
  if (state.folder) params.set('folder', state.folder);
  for (const t of state.selectedTopics) params.append('topic', t);
  if (state.projectId) params.set('project', String(state.projectId));
  if (state.q.trim()) params.set('q', state.q.trim());
  let data;
  try {
    data = await api(`/items?${params}`);
  } catch {
    return;
  }
  if (!state.feedOpen) return;
  const scroller = document.getElementById('feed-scroller');
  if (!scroller) return;
  const have = new Set(state.feed.map((item) => item.id));
  for (const item of data.items || []) {
    if (have.has(item.id)) continue;
    have.add(item.id);
    state.feed.push(item);
    scroller.append(feedSlide(item));
  }
}

const SHARE_DB_NAME = 'dashbird-library-share';

function openShareDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('pending')) {
        db.createObjectStore('pending', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * @param {IDBDatabase} db
 * @param {string} store
 * @param {IDBTransactionMode} mode
 * @param {(store: IDBObjectStore) => IDBRequest} run
 */
function shareDbRequest(db, store, mode, run) {
  return new Promise((resolve, reject) => {
    const req = run(db.transaction(store, mode).objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function pendingShareCount() {
  const db = await openShareDb();
  const count = await shareDbRequest(db, 'pending', 'readonly', (store) => store.count());
  db.close();
  return Number(count) || 0;
}

function showPendingShares(count) {
  const box = $('notice');
  if (!box) return;
  if (!count) {
    if (box.dataset.pendingShares === '1') {
      box.hidden = true;
      box.replaceChildren();
      delete box.dataset.pendingShares;
    }
    return;
  }
  box.hidden = false;
  box.className = 'notice';
  box.dataset.pendingShares = '1';
  box.replaceChildren(
    el('p', {
      class: 'notice__head',
      text: count === 1 ? '1 TikTok share is waiting on this phone' : `${count} TikTok shares are waiting on this phone`,
    }),
    el('p', {
      class: 'notice__body',
      text: 'They have not reached the Library yet. They will be sent again while this page is open.',
    }),
  );
}

/**
 * Store the share-only token in this browser so the installed Library app can
 * upload TikTok shares when the request has no login cookie. Then ask the
 * service worker to send any shares that are still waiting.
 */
async function prepareShareUploads() {
  try {
    const data = await api('/share-token');
    const token = String(data?.token || '');
    if (token) {
      const db = await openShareDb();
      await shareDbRequest(db, 'settings', 'readwrite', (store) => store.put({ key: 'token', value: token }));
      db.close();
    }
  } catch {
    // The page can still show the library if the token request fails.
  }
  try {
    const reg = await navigator.serviceWorker?.getRegistration('/library/');
    const worker = reg?.active || navigator.serviceWorker?.controller;
    worker?.postMessage({ type: 'flush-library-shares' });
  } catch {
    // No service worker in this browser.
  }
  try {
    showPendingShares(await pendingShareCount());
    window.setTimeout(async () => {
      try {
        showPendingShares(await pendingShareCount());
      } catch {
        /* ignore */
      }
    }, 4000);
  } catch {
    /* IndexedDB unavailable */
  }
}

function init() {
  readShareParams();
  void prepareShareUploads();

  $('add-form').addEventListener('submit', onAdd);
  $('add-open').addEventListener('click', () => setAddOpen($('add-pop').hidden));
  document.addEventListener('click', (ev) => {
    if ($('add-pop').hidden) return;
    if ($('add-root').contains(/** @type {Node} */ (ev.target))) return;
    setAddOpen(false);
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !$('add-pop').hidden && !state.feedOpen) {
      setAddOpen(false);
    }
  });
  $('tab-kept').addEventListener('click', () => {
    state.tab = 'kept';
    renderTabs();
    syncFloatingWatch(state.kept.length > 0 && !state.feedOpen);
  });
  $('tab-rejected').addEventListener('click', () => {
    state.tab = 'rejected';
    renderTabs();
    syncFloatingWatch(false);
  });

  let searchTimer = 0;
  $('search').addEventListener('input', (ev) => {
    state.q = /** @type {HTMLInputElement} */ (ev.target).value;
    renderTopics();
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => void loadKept(), 220);
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refreshAll().catch(() => {});
  });
  window.addEventListener('popstate', () => {
    if (state.feedOpen) {
      closeFeed(true);
      return;
    }
    if (pendingRevealId) {
      const id = pendingRevealId;
      pendingRevealId = '';
      requestAnimationFrame(() => void revealListVideo(id));
    }
  });

  renderTabs();
  renderFolders();
  refreshAll().catch(() => {
    $('status-line').textContent = "Couldn't load the library. Reload to try again.";
    $('status-line').classList.add('status-line--bad');
  });
}

init();
