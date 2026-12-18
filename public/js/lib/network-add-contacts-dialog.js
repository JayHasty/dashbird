/**
 * Dialogs for adding new contacts to a network group from a name list.
 */

import { compareContactSearchNameRank } from './network-contact-search.js';
import { NETWORK_LABELS } from './network-labels.js';

/**
 * @param {{ title?: string, hint?: string, placeholder?: string }} [opts]
 * @returns {Promise<string[] | null>}
 */
export function openNamesListDialog(opts = {}) {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'network-crm__img-pick-backdrop network-crm__enrich-backdrop';
    backdrop.setAttribute('role', 'presentation');

    const dialog = document.createElement('div');
    dialog.className = 'network-crm__img-pick-dialog network-crm__enrich-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', opts.title || 'Add new contacts');

    const header = document.createElement('div');
    header.className = 'network-crm__img-pick-dialog-header';
    const title = document.createElement('h3');
    title.className = 'network-crm__img-pick-dialog-title';
    title.textContent = opts.title || 'Add new contacts';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'network-crm__btn network-crm__btn--tiny';
    closeBtn.textContent = 'Close';
    header.append(title, closeBtn);

    const hint = document.createElement('p');
    hint.className = 'network-crm__img-pick-hint muted';
    hint.textContent =
      opts.hint || 'One name per line. Creates a contact card for each and adds them to this group.';

    const ta = document.createElement('textarea');
    ta.className = 'network-crm__input';
    ta.rows = 8;
    ta.placeholder = opts.placeholder || 'Alex Chen\nJordan Lee';
    ta.autocomplete = 'off';

    const actions = document.createElement('div');
    actions.className = 'network-crm__img-pick-dialog-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'network-crm__btn';
    cancelBtn.textContent = 'Cancel';
    const submitBtn = document.createElement('button');
    submitBtn.type = 'button';
    submitBtn.className = 'network-crm__btn network-crm__btn--primary';
    submitBtn.textContent = 'Continue';
    actions.append(cancelBtn, submitBtn);

    let settled = false;
    function finish(/** @type {string[] | null} */ value) {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
      resolve(value);
    }

    function onKey(e) {
      if (e.key === 'Escape') finish(null);
    }

    function parseNames() {
      return String(ta.value || '')
        .split(/\n+/)
        .map((n) => n.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
    }

    closeBtn.addEventListener('click', () => finish(null));
    cancelBtn.addEventListener('click', () => finish(null));
    submitBtn.addEventListener('click', () => {
      const names = parseNames();
      if (!names.length) {
        ta.focus();
        return;
      }
      finish(names);
    });
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) finish(null);
    });

    dialog.append(header, hint, ta, actions);
    backdrop.append(dialog);
    document.body.append(backdrop);
    document.addEventListener('keydown', onKey);
    ta.focus();
  });
}

/**
 * Exact-name collision: create another card, or skip this name.
 * @param {{ name: string, existingLabel?: string }} opts
 * @returns {Promise<'create' | 'skip' | null>}
 */
export function openExactNameConflictDialog(opts) {
  return new Promise((resolve) => {
    const name = String(opts.name || '').trim();
    const existingLabel = String(opts.existingLabel || name).trim() || name;

    const backdrop = document.createElement('div');
    backdrop.className = 'network-crm__img-pick-backdrop network-crm__enrich-backdrop';
    backdrop.setAttribute('role', 'presentation');

    const dialog = document.createElement('div');
    dialog.className = 'network-crm__img-pick-dialog network-crm__enrich-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', 'Name already exists');

    const header = document.createElement('div');
    header.className = 'network-crm__img-pick-dialog-header';
    const title = document.createElement('h3');
    title.className = 'network-crm__img-pick-dialog-title';
    title.textContent = 'Name already exists';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'network-crm__btn network-crm__btn--tiny';
    closeBtn.textContent = 'Close';
    header.append(title, closeBtn);

    const hint = document.createElement('p');
    hint.className = 'network-crm__img-pick-hint muted';
    hint.textContent = `“${name}” matches existing contact “${existingLabel}”. Create another card, or skip this name?`;

    const listEl = document.createElement('div');
    listEl.className = 'network-crm__enrich-options';

    let settled = false;
    function finish(/** @type {'create' | 'skip' | null} */ value) {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
      resolve(value);
    }

    function onKey(e) {
      if (e.key === 'Escape') finish(null);
    }

    /**
     * @param {string} label
     * @param {string} desc
     * @param {'create' | 'skip'} value
     */
    function addOption(label, desc, value) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'network-crm__enrich-option';
      const textWrap = document.createElement('span');
      textWrap.className = 'network-crm__enrich-option-text';
      const strong = document.createElement('strong');
      strong.textContent = label;
      const p = document.createElement('span');
      p.className = 'muted';
      p.textContent = desc;
      textWrap.append(strong, p);
      btn.append(textWrap);
      btn.addEventListener('click', () => finish(value));
      listEl.append(btn);
    }

    addOption('New contact', 'Create another card with this name and add it to the group', 'create');
    addOption('Skip', 'Do not create or add this name', 'skip');

    closeBtn.addEventListener('click', () => finish(null));
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) finish(null);
    });

    dialog.append(header, hint, listEl);
    backdrop.append(dialog);
    document.body.append(backdrop);
    document.addEventListener('keydown', onKey);
  });
}

/**
 * Exact displayName match (case-insensitive).
 * @param {object[]} contacts
 * @param {string} name
 */
export function findExactDisplayNameMatch(contacts, name) {
  const needle = String(name || '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!needle) return null;
  for (const c of contacts || []) {
    const dn = String(c?.displayName || '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    if (dn === needle) return c;
  }
  return null;
}

/**
 * @param {object} contact
 * @param {string} className
 */
function pickAvatarEl(contact, className) {
  const box = document.createElement('div');
  box.className = className;
  if (contact?.avatarUrl) {
    const img = document.createElement('img');
    img.src = `${contact.avatarUrl}${contact.avatarUrl.includes('?') ? '&' : '?'}t=${encodeURIComponent(contact.updatedAt || '')}`;
    img.alt = '';
    img.width = 48;
    img.height = 48;
    box.append(img);
    return box;
  }
  const first = String(contact?.firstName || '').trim();
  const last = String(contact?.lastName || '').trim();
  const initials =
    first || last
      ? `${first.charAt(0)}${last.charAt(0)}`.toUpperCase()
      : String(contact?.displayName || '?')
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .map((p, i, arr) => (i === 0 || i === arr.length - 1 ? p[0] || '' : ''))
          .join('')
          .toUpperCase()
          .slice(0, 2);
  box.textContent = initials || '?';
  return box;
}

/**
 * Search existing contacts to link, or create a new contact (company prefilled by caller).
 * @param {{
 *   contacts: object[],
 *   excludeIds?: Iterable<string>,
 *   title?: string,
 *   hint?: string,
 *   orgLabel?: string,
 * }} opts
 * @returns {Promise<
 *   | { action: 'link', contactId: string }
 *   | { action: 'create', displayName: string, title: string }
 *   | null
 * >}
 */
export function openPickContactDialog(opts = {}) {
  return new Promise((resolve) => {
    const exclude = new Set(
      [...(opts.excludeIds || [])].map((id) => String(id || '')).filter(Boolean),
    );
    const pool = (opts.contacts || []).filter((c) => c?.id && !exclude.has(String(c.id)));
    const orgLabel = String(opts.orgLabel || '').trim();

    const backdrop = document.createElement('div');
    backdrop.className = 'network-crm__img-pick-backdrop network-crm__enrich-backdrop';
    backdrop.setAttribute('role', 'presentation');

    const dialog = document.createElement('div');
    dialog.className =
      'network-crm__img-pick-dialog network-crm__enrich-dialog network-crm__pick-contact-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', opts.title || 'Link person');

    const header = document.createElement('div');
    header.className = 'network-crm__img-pick-dialog-header';
    const title = document.createElement('h3');
    title.className = 'network-crm__img-pick-dialog-title';
    title.textContent = opts.title || 'Link person';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'network-crm__btn network-crm__btn--tiny';
    closeBtn.textContent = 'Close';
    header.append(title, closeBtn);

    const hint = document.createElement('p');
    hint.className = 'network-crm__img-pick-hint muted';
    hint.textContent =
      opts.hint ||
      (orgLabel
        ? `Search your network, or add someone new — they’ll be linked to ${orgLabel}.`
        : 'Search your network, or add someone new.');

    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'network-crm__input';
    search.placeholder = 'Search contacts…';
    search.autocomplete = 'off';
    search.setAttribute('aria-label', 'Search contacts');

    const results = document.createElement('div');
    results.className = 'network-crm__pick-contact-list';
    results.setAttribute('role', 'listbox');
    results.setAttribute('aria-label', 'Matching contacts');

    const createWrap = document.createElement('div');
    createWrap.className = 'network-crm__pick-contact-create';
    const createLabel = document.createElement('div');
    createLabel.className = 'network-crm__checks-label';
    createLabel.textContent = 'Not in your network?';
    const nameField = document.createElement('label');
    nameField.className = 'network-crm__field';
    const nameSpan = document.createElement('span');
    nameSpan.textContent = 'Name';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'network-crm__input';
    nameInput.placeholder = 'Full name';
    nameInput.autocomplete = 'off';
    nameField.append(nameSpan, nameInput);
    const titleField = document.createElement('label');
    titleField.className = 'network-crm__field';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = 'Title (optional)';
    const titleInput = document.createElement('input');
    titleInput.type = 'text';
    titleInput.className = 'network-crm__input';
    titleInput.placeholder = 'Role / title';
    titleInput.autocomplete = 'off';
    titleField.append(titleSpan, titleInput);
    const createBtn = document.createElement('button');
    createBtn.type = 'button';
    createBtn.className = 'network-crm__btn network-crm__btn--primary';
    createBtn.textContent = orgLabel ? `Add contact · ${orgLabel}` : 'Add contact';
    createWrap.append(createLabel, nameField, titleField, createBtn);

    let settled = false;
    function finish(/** @type {{ action: 'link', contactId: string } | { action: 'create', displayName: string, title: string } | null} */ value) {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
      resolve(value);
    }

    function onKey(e) {
      if (e.key === 'Escape') finish(null);
    }

    function contactHay(c) {
      return [c.displayName, c.nickname, ...(c.aliases || []), c.org, c.title, c.networkCircles]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
    }

    function renderResults() {
      results.replaceChildren();
      const q = search.value.trim().toLowerCase();
      if (q && !nameInput.value.trim()) nameInput.value = search.value.trim();
      const matches = pool
        .filter((c) => {
          if (!q) return true;
          return contactHay(c).includes(q);
        })
        .sort((a, b) => compareContactSearchNameRank(a, b, q))
        .slice(0, 40);
      if (!matches.length) {
        const empty = document.createElement('p');
        empty.className = 'muted network-crm__people-empty';
        empty.textContent = q
          ? 'No matching contacts — add them below.'
          : pool.length
            ? 'Type to filter, or pick someone below.'
            : 'No other contacts available — add someone new below.';
        results.append(empty);
        return;
      }
      for (const c of matches) {
        const row = document.createElement('div');
        row.className = 'network-crm__pick-contact-row';
        row.setAttribute('role', 'option');
        row.append(pickAvatarEl(c, 'network-crm__avatar network-crm__avatar--sm'));
        const meta = document.createElement('div');
        meta.className = 'network-crm__pick-contact-meta';
        const nameEl = document.createElement('div');
        nameEl.className = 'network-crm__pick-contact-name';
        nameEl.append(document.createTextNode(c.displayName || 'Untitled'));
        if (c.nickname) {
          const nick = document.createElement('span');
          nick.className = 'muted';
          nick.textContent = ` ${c.nickname}`;
          nameEl.append(nick);
        }
        const sub = document.createElement('div');
        sub.className = 'muted network-crm__pick-contact-sub';
        sub.textContent = [c.title, c.org].filter(Boolean).join(' · ');
        meta.append(nameEl);
        if (sub.textContent) meta.append(sub);
        const linkBtn = document.createElement('button');
        linkBtn.type = 'button';
        linkBtn.className = 'network-crm__btn network-crm__btn--tiny network-crm__btn--primary';
        linkBtn.textContent = 'Link';
        linkBtn.addEventListener('click', () => finish({ action: 'link', contactId: String(c.id) }));
        row.append(meta, linkBtn);
        results.append(row);
      }
    }

    search.addEventListener('input', () => {
      const q = search.value.trim();
      if (q) nameInput.value = q;
      renderResults();
    });

    createBtn.addEventListener('click', () => {
      const displayName = String(nameInput.value || search.value || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!displayName) {
        nameInput.focus();
        return;
      }
      finish({
        action: 'create',
        displayName,
        title: String(titleInput.value || '')
          .replace(/\s+/g, ' ')
          .trim(),
      });
    });

    closeBtn.addEventListener('click', () => finish(null));
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) finish(null);
    });

    dialog.append(header, hint, search, results, createWrap);
    backdrop.append(dialog);
    document.body.append(backdrop);
    document.addEventListener('keydown', onKey);
    renderResults();
    search.focus();
  });
}

const INGEST_TEXT_FIELDS = [
  'displayName',
  'nickname',
  'org',
  'title',
  'location',
  'address',
  'relationshipStatus',
  'rating',
  'howWeMet',
  'notes',
  'email',
  'phone',
  'officePhone',
  'signal',
  'whatsapp',
  'messenger',
  'linkedin',
  'other',
];

/**
 * Fill form controls from a structured ingest payload.
 * Skips empty parse values so typed text stays put.
 * @param {HTMLFormElement} form
 * @param {Record<string, unknown>} fields
 * @returns {number}
 */
export function applyContactIngestFields(form, fields) {
  const src = fields && typeof fields === 'object' ? fields : {};
  let filled = 0;
  for (const name of INGEST_TEXT_FIELDS) {
    const raw = src[name];
    if (raw == null || String(raw).trim() === '') continue;
    const el = form.elements.namedItem(name);
    if (!el || !('value' in el)) continue;
    const next = String(raw).trim();
    if (el instanceof HTMLSelectElement && ![...el.options].some((o) => o.value === next)) continue;
    el.value = next;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    filled += 1;
  }
  if (Array.isArray(src.aliases) && src.aliases.length) {
    const el = form.elements.namedItem('aliases');
    if (el && 'value' in el) {
      el.value = src.aliases.map((a) => String(a).trim()).filter(Boolean).join(', ');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      filled += 1;
    }
  }
  if (Array.isArray(src.urls) && src.urls.length) {
    const el = form.elements.namedItem('urls');
    if (el && 'value' in el) {
      el.value = src.urls.map((u) => String(u).trim()).filter(Boolean).join('\n');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      filled += 1;
    }
  }
  if (Array.isArray(src.kinds)) {
    for (const kind of src.kinds) {
      const id = String(kind || '').trim().toLowerCase();
      if (!/^[a-z_]+$/.test(id)) continue;
      const cb = form.querySelector(`[name="kind-${id}"]`);
      if (cb instanceof HTMLInputElement && cb.type === 'checkbox' && !cb.checked) {
        cb.checked = true;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
        filled += 1;
      }
    }
  }
  return filled;
}

/**
 * Screenshot and speech controls for the add-contact form.
 * Parsing fills fields. It does not save the contact.
 * @param {HTMLFormElement} form
 * @returns {{ root: HTMLElement, abort: () => void }}
 */
export function mountContactIngestControls(form) {
  const wrap = document.createElement('div');
  wrap.className = 'mobile-network__ingest';

  const hint = document.createElement('p');
  hint.className = 'mobile-network__ingest-hint';
  hint.textContent = 'Read screenshots or a spoken note into this form. You still review it and tap Create.';

  const row = document.createElement('div');
  row.className = 'mobile-network__ingest-row';

  const shotsBtn = document.createElement('button');
  shotsBtn.type = 'button';
  shotsBtn.className = 'mobile-network__action';
  shotsBtn.textContent = 'Add screenshots';

  const speechBtn = document.createElement('button');
  speechBtn.type = 'button';
  speechBtn.className = 'mobile-network__action';
  speechBtn.textContent = 'Record speech';
  speechBtn.setAttribute('aria-pressed', 'false');

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/*';
  fileInput.multiple = true;
  fileInput.hidden = true;
  fileInput.setAttribute('aria-label', 'Contact screenshots');

  const status = document.createElement('p');
  status.className = 'mobile-network__save-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.hidden = true;

  row.append(shotsBtn, speechBtn);
  wrap.append(hint, row, fileInput, status);

  let disposed = false;
  let busy = false;
  /** @type {AbortController | null} */
  let fetchAbort = null;
  /** @type {null | { abort: () => void, finish: () => Promise<{ kind: 'transcript', status: string, text: string } | { kind: 'audio', audio: { dataUrl: string, mimeType: string } }> }} */
  let speechSession = null;
  /** True while the mic is opening and speechSession is not assigned yet. */
  let arming = false;
  let speechToken = 0;

  function showStatus(text, isErr) {
    status.hidden = !text;
    status.textContent = text || '';
    status.classList.toggle('mobile-network__save-status--err', Boolean(isErr));
  }

  function setBusy(next) {
    busy = next;
    const listening = Boolean(speechSession) || arming;
    shotsBtn.disabled = next || listening;
    speechBtn.disabled = next && !listening;
    fileInput.disabled = next || listening;
    const submit = form.querySelector('[type="submit"]');
    if (submit instanceof HTMLButtonElement) submit.disabled = next || listening;
  }

  function resetSpeechButton() {
    speechSession = null;
    arming = false;
    speechBtn.textContent = 'Record speech';
    speechBtn.classList.remove('mobile-network__action--recording');
    speechBtn.setAttribute('aria-pressed', 'false');
    setBusy(busy);
  }

  /**
   * @param {Record<string, unknown>} body
   * @param {string} doneLabel
   */
  async function postIngest(body, doneLabel) {
    fetchAbort?.abort();
    const controller = new AbortController();
    fetchAbort = controller;
    let response;
    try {
      response = await fetch('/api/network/contacts/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError' || disposed) return;
      showStatus('Couldn’t reach contact reading. Try again.', true);
      return;
    }
    if (disposed || controller.signal.aborted) return;
    const payload = await response.json().catch(() => ({}));
    if (disposed || controller.signal.aborted) return;
    if (!response.ok || payload.ok === false) {
      if (response.status === 404) {
        showStatus('Contact reading isn’t loaded yet. Try again after the app restarts.', true);
        return;
      }
      showStatus(payload.message || 'Couldn’t read that contact.', true);
      return;
    }
    const count = applyContactIngestFields(form, payload.fields || {});
    if (!count) {
      showStatus(payload.message || 'No contact details found. Try again, or fill the form yourself.', true);
      return;
    }
    const heard = String(payload.transcript || '').replace(/\s+/g, ' ').trim();
    const heardBit = heard ? ` Heard: ${heard.slice(0, 160)}${heard.length > 160 ? '…' : ''}` : '';
    showStatus(`${payload.message || doneLabel}${heardBit}`, false);
  }

  shotsBtn.addEventListener('click', () => {
    if (busy || speechSession) return;
    fileInput.click();
  });

  fileInput.addEventListener('change', async () => {
    const files = [...(fileInput.files || [])];
    fileInput.value = '';
    if (!files.length || disposed) return;
    const picked = files.slice(0, 4);
    const extra = files.length > 4 ? ' Using the first 4.' : '';
    setBusy(true);
    showStatus(`Reading screenshots…${extra}`, false);
    try {
      /** @type {{ dataUrl: string }[]} */
      const images = [];
      let skipped = 0;
      for (const file of picked) {
        try {
          images.push({ dataUrl: await fileToJpegDataUrl(file) });
        } catch {
          skipped += 1;
        }
      }
      if (disposed) return;
      if (!images.length) {
        showStatus('Couldn’t read those photos. Use a JPEG, PNG, or WebP screenshot.', true);
        return;
      }
      const skipNote = skipped ? ` Skipped ${skipped} unreadable file${skipped === 1 ? '' : 's'}.` : '';
      await postIngest(
        { images },
        `Filled from ${images.length} screenshot${images.length === 1 ? '' : 's'}. Review, then Create.${skipNote}`,
      );
    } catch {
      if (!disposed) showStatus('Couldn’t read those screenshots.', true);
    } finally {
      if (!disposed) setBusy(false);
    }
  });

  speechBtn.addEventListener('click', () => {
    if (busy && !speechSession && !arming) return;
    if (speechSession) {
      void finishSpeech();
      return;
    }
    if (arming) {
      speechToken += 1;
      resetSpeechButton();
      showStatus('', false);
      return;
    }
    void beginSpeech();
  });

  async function beginSpeech() {
    const token = ++speechToken;
    arming = true;
    speechBtn.textContent = 'Stop speech';
    speechBtn.classList.add('mobile-network__action--recording');
    speechBtn.setAttribute('aria-pressed', 'true');
    setBusy(false);
    showStatus('Listening… tap Stop speech when you’re done.', false);

    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) {
      try {
        const session = await beginAudioSession();
        if (speechToken !== token || disposed) {
          session.abort();
          return;
        }
        speechSession = session;
        arming = false;
        setBusy(busy);
      } catch (err) {
        if (speechToken === token && !disposed) {
          resetSpeechButton();
          showStatus(speechErrorText(err), true);
        }
      }
      return;
    }

    let handle;
    try {
      handle = beginWebSession(Ctor);
    } catch {
      handle = null;
    }
    if (!handle) {
      try {
        const session = await beginAudioSession();
        if (speechToken !== token || disposed) {
          session.abort();
          return;
        }
        speechSession = session;
        arming = false;
        setBusy(busy);
      } catch (err) {
        if (speechToken === token && !disposed) {
          resetSpeechButton();
          showStatus(speechErrorText(err), true);
        }
      }
      return;
    }
    speechSession = handle;
    arming = false;
    setBusy(busy);
    handle.done.then(async (result) => {
      if (speechToken !== token || disposed || speechSession !== handle) return;
      if (result.text) return;
      if (result.status === 'denied') {
        resetSpeechButton();
        showStatus('Microphone permission was blocked.', true);
        return;
      }
      if (result.status !== 'unavailable') return;
      try {
        speechSession = null;
        arming = true;
        setBusy(false);
        const audio = await beginAudioSession();
        if (speechToken !== token || disposed) {
          audio.abort();
          return;
        }
        speechSession = audio;
        arming = false;
        setBusy(busy);
        showStatus('Listening… tap Stop speech when you’re done.', false);
      } catch (err) {
        if (speechToken === token && !disposed) {
          resetSpeechButton();
          showStatus(speechErrorText(err), true);
        }
      }
    });
  }

  async function finishSpeech() {
    const current = speechSession;
    const token = speechToken;
    speechSession = null;
    arming = false;
    speechBtn.textContent = 'Record speech';
    speechBtn.classList.remove('mobile-network__action--recording');
    speechBtn.setAttribute('aria-pressed', 'false');
    if (!current) {
      setBusy(false);
      return;
    }
    setBusy(true);
    showStatus('Filling from speech…', false);
    try {
      const result = await current.finish();
      if (disposed || speechToken !== token) return;
      if (result.kind === 'audio') {
        await postIngest({ audio: result.audio }, 'Filled from speech. Review, then Create.');
        return;
      }
      if (result.status === 'cancelled') return;
      if (result.text) {
        await postIngest({ transcript: result.text }, 'Filled from speech. Review, then Create.');
        return;
      }
      if (result.status === 'denied') {
        showStatus('Microphone permission was blocked.', true);
        return;
      }
      if (result.status === 'unavailable') {
        showStatus('Speech recognition isn’t available in this browser.', true);
        return;
      }
      showStatus('Didn’t catch any speech. Try again.', true);
    } catch (err) {
      if (!disposed && speechToken === token) showStatus(speechErrorText(err), true);
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  function abort() {
    disposed = true;
    speechToken += 1;
    fetchAbort?.abort();
    const current = speechSession;
    speechSession = null;
    try {
      current?.abort();
    } catch {
      /* ignore */
    }
  }

  return { root: wrap, abort };
}

const CREATE_CONTACT_RELATIONSHIPS = [
  'Lead',
  'Acquaintance',
  'Cultivating',
  'Inner Circle',
  'Collaborator',
  'Meta',
  'Family',
  'Paused',
  'Former',
];

const CREATE_CONTACT_RATINGS = ['Fan', 'Hot', 'Warm', 'Cold'];

/**
 * Desktop new-contact dialog. Ingest fills the form. Create is the only save.
 * @param {{ relationshipOptions?: string[] }} [opts]
 * @returns {Promise<object | null>}
 */
export function openCreateContactDialog(opts = {}) {
  const relationshipOptions = (
    Array.isArray(opts.relationshipOptions) && opts.relationshipOptions.length
      ? opts.relationshipOptions
      : CREATE_CONTACT_RELATIONSHIPS
  )
    .map((item) => String(item || '').trim())
    .filter(Boolean);

  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'network-crm__img-pick-backdrop network-crm__enrich-backdrop';
    backdrop.setAttribute('role', 'presentation');

    const dialog = document.createElement('div');
    dialog.className = 'network-crm__img-pick-dialog network-crm__create-contact-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', 'New contact');

    const header = document.createElement('div');
    header.className = 'network-crm__img-pick-dialog-header';
    const title = document.createElement('h3');
    title.className = 'network-crm__img-pick-dialog-title';
    title.textContent = 'New contact';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'network-crm__btn network-crm__btn--tiny';
    closeBtn.textContent = 'Close';
    header.append(title, closeBtn);

    const form = document.createElement('form');
    form.className = 'network-crm__form network-crm__create-contact-form';
    form.noValidate = true;
    form.autocomplete = 'off';

    const ingest = mountContactIngestControls(form);

    /**
     * @param {string} label
     * @param {string} name
     * @param {{ type?: string, rows?: number, options?: string[], placeholder?: string }} [fieldOpts]
     */
    function field(label, name, fieldOpts = {}) {
      const wrap = document.createElement('label');
      wrap.className = 'network-crm__field';
      if (fieldOpts.rows) wrap.classList.add('network-crm__field--full');
      const span = document.createElement('span');
      span.textContent = label;
      /** @type {HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement} */
      let input;
      if (Array.isArray(fieldOpts.options)) {
        const sel = document.createElement('select');
        sel.className = 'network-crm__input';
        const blank = document.createElement('option');
        blank.value = '';
        blank.textContent = '—';
        sel.append(blank);
        for (const opt of fieldOpts.options) {
          const o = document.createElement('option');
          o.value = opt;
          o.textContent = opt;
          sel.append(o);
        }
        input = sel;
      } else if (fieldOpts.rows && fieldOpts.rows > 1) {
        const ta = document.createElement('textarea');
        ta.className = 'network-crm__input';
        ta.rows = fieldOpts.rows;
        input = ta;
      } else {
        const el = document.createElement('input');
        el.type = fieldOpts.type || 'text';
        el.className = 'network-crm__input';
        input = el;
      }
      input.name = name;
      input.autocomplete = 'off';
      if (fieldOpts.placeholder) input.placeholder = fieldOpts.placeholder;
      wrap.append(span, input);
      return wrap;
    }

    const kindsBox = document.createElement('div');
    kindsBox.className = 'network-crm__checks network-crm__checks--field';
    const kindsLabel = document.createElement('span');
    kindsLabel.className = 'network-crm__checks-label';
    kindsLabel.textContent = 'Type';
    kindsBox.append(kindsLabel);
    for (const k of ['friend', 'organizer', 'business', 'family']) {
      const lab = document.createElement('label');
      lab.className = 'network-crm__check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.name = `kind-${k}`;
      cb.value = k;
      cb.checked = k === 'friend';
      lab.append(cb, document.createTextNode(` ${k[0].toUpperCase()}${k.slice(1)}`));
      kindsBox.append(lab);
    }

    const nameStatus = document.createElement('p');
    nameStatus.className = 'network-crm__img-pick-dialog-status network-crm__status--err';
    nameStatus.hidden = true;

    const actions = document.createElement('div');
    actions.className = 'network-crm__img-pick-dialog-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'network-crm__btn';
    cancelBtn.textContent = 'Cancel';
    const createBtn = document.createElement('button');
    createBtn.type = 'submit';
    createBtn.className = 'network-crm__btn network-crm__btn--primary';
    createBtn.textContent = 'Create';
    actions.append(cancelBtn, createBtn);

    form.append(
      ingest.root,
      field('Name', 'displayName', { placeholder: 'Full name' }),
      field('Nickname', 'nickname'),
      field(NETWORK_LABELS.aliases, 'aliases', { placeholder: 'Comma-separated' }),
      field(NETWORK_LABELS.organization, 'org'),
      field('Title', 'title'),
      field(NETWORK_LABELS.location, 'location'),
      field('Address', 'address', { rows: 2 }),
      field('Phone', 'phone', { type: 'tel' }),
      field('Office phone', 'officePhone', { type: 'tel' }),
      field('Email', 'email', { type: 'email' }),
      field('Signal', 'signal'),
      field('WhatsApp', 'whatsapp'),
      field('FB Messenger', 'messenger'),
      field('LinkedIn', 'linkedin'),
      field('Other', 'other'),
      field('Links', 'urls', { rows: 2, placeholder: 'One per line' }),
      field('How we met', 'howWeMet', { rows: 3 }),
      field('Notes', 'notes', { rows: 3 }),
      field('Relationship', 'relationshipStatus', { options: relationshipOptions }),
      field('Status', 'rating', { options: CREATE_CONTACT_RATINGS }),
      kindsBox,
      nameStatus,
      actions,
    );

    let settled = false;
    /** @param {object | null} value */
    function finish(value) {
      if (settled) return;
      settled = true;
      ingest.abort();
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
      resolve(value);
    }

    /** @param {KeyboardEvent} e */
    function onKey(e) {
      if (e.key === 'Escape') finish(null);
    }

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (createBtn.disabled) return;
      const fd = new FormData(form);
      const displayName = String(fd.get('displayName') || '').trim();
      if (!displayName) {
        nameStatus.hidden = false;
        nameStatus.textContent = 'Name is required';
        const input = form.querySelector('[name="displayName"]');
        if (input instanceof HTMLInputElement) input.focus();
        return;
      }
      const kinds = ['friend', 'organizer', 'business', 'family'].filter(
        (k) => form.querySelector(`[name="kind-${k}"]`)?.checked,
      );
      const channelPairs = [
        ['phone', 'phone'],
        ['officePhone', 'office_phone'],
        ['email', 'email'],
        ['signal', 'signal'],
        ['whatsapp', 'whatsapp'],
        ['messenger', 'messenger'],
        ['linkedin', 'linkedin'],
        ['other', 'other'],
      ];
      const preferredContactMethods = channelPairs
        .filter(([name]) => String(fd.get(name) || '').trim())
        .map(([, method]) => method);
      const urls = String(fd.get('urls') || '')
        .split(/\n+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const aliases = String(fd.get('aliases') || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      finish({
        displayName,
        nickname: String(fd.get('nickname') || '').trim(),
        aliases,
        org: String(fd.get('org') || '').trim(),
        title: String(fd.get('title') || '').trim(),
        location: String(fd.get('location') || '').trim(),
        address: String(fd.get('address') || '').trim(),
        relationshipStatus: String(fd.get('relationshipStatus') || '').trim(),
        rating: String(fd.get('rating') || '').trim(),
        howWeMet: String(fd.get('howWeMet') || '').trim(),
        notes: String(fd.get('notes') || '').trim(),
        kinds: kinds.length ? kinds : ['friend'],
        preferredContactMethods,
        channels: {
          email: String(fd.get('email') || '').trim() || null,
          phone: String(fd.get('phone') || '').trim() || null,
          officePhone: String(fd.get('officePhone') || '').trim() || null,
          signal: String(fd.get('signal') || '').trim() || null,
          whatsapp: String(fd.get('whatsapp') || '').trim() || null,
          messenger: String(fd.get('messenger') || '').trim() || null,
          linkedin: String(fd.get('linkedin') || '').trim() || null,
          other: String(fd.get('other') || '').trim() || null,
          urls,
        },
      });
    });

    closeBtn.addEventListener('click', () => finish(null));
    cancelBtn.addEventListener('click', () => finish(null));
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) finish(null);
    });

    dialog.append(header, form);
    backdrop.append(dialog);
    document.body.append(backdrop);
    document.addEventListener('keydown', onKey);
    const nameInput = form.querySelector('[name="displayName"]');
    if (nameInput instanceof HTMLInputElement) nameInput.focus();
  });
}

/**
 * @param {File | Blob} file
 */
function fileToJpegDataUrl(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const maxEdge = 1600;
      let width = img.naturalWidth || img.width;
      let height = img.naturalHeight || img.height;
      if (!width || !height) {
        reject(new Error('bad_image'));
        return;
      }
      const scale = Math.min(1, maxEdge / Math.max(width, height));
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('bad_image'));
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error('bad_image'));
            return;
          }
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('bad_image'));
          reader.readAsDataURL(blob);
        },
        'image/jpeg',
        0.72,
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('bad_image'));
    };
    img.src = url;
  });
}

/**
 * @param {new () => SpeechRecognition} Ctor
 */
function beginWebSession(Ctor) {
  const rec = new Ctor();
  let finalText = '';
  let interimText = '';
  let status = 'heard';
  let settled = false;
  /** @type {(value: { status: string, text: string }) => void} */
  let resolveDone = () => {};
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });
  function spokenText() {
    const final = finalText.trim();
    const interim = interimText.trim();
    if (!interim) return final;
    if (!final) return interim;
    if (final.endsWith(interim)) return final;
    return `${final} ${interim}`.replace(/\s+/g, ' ').trim();
  }
  function settle() {
    if (settled) return;
    settled = true;
    resolveDone({ status, text: spokenText() });
  }
  rec.lang = 'en-US';
  rec.continuous = true;
  rec.interimResults = true;
  rec.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const piece = event.results[i][0]?.transcript || '';
      if (event.results[i].isFinal) finalText = `${finalText} ${piece}`.trim();
      else interim += piece;
    }
    interimText = interim.trim();
  };
  rec.onerror = (event) => {
    const code = String(event?.error || '');
    if (code === 'not-allowed' || code === 'audio-capture') status = 'denied';
    else if (code === 'aborted') status = 'cancelled';
    else if (code === 'no-speech') return;
    else status = 'unavailable';
  };
  rec.onend = () => settle();
  rec.start();
  return {
    done,
    abort() {
      status = 'cancelled';
      try {
        rec.abort();
      } catch {
        settle();
      }
    },
    finish() {
      try {
        rec.stop();
      } catch {
        settle();
      }
      return done.then((result) => ({ kind: 'transcript', ...result }));
    },
  };
}

async function beginAudioSession() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    throw new Error('mic_unavailable');
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : MediaRecorder.isTypeSupported('audio/webm')
      ? 'audio/webm'
      : '';
  const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
  /** @type {Blob[]} */
  const chunks = [];
  recorder.addEventListener('dataavailable', (event) => {
    if (event.data?.size) chunks.push(event.data);
  });
  recorder.start();
  function stopTracks() {
    for (const track of stream.getTracks()) track.stop();
  }
  return {
    abort() {
      stopTracks();
      try {
        if (recorder.state !== 'inactive') recorder.stop();
      } catch {
        /* ignore */
      }
    },
    finish() {
      return new Promise((resolve, reject) => {
        recorder.addEventListener('stop', () => {
          stopTracks();
          const type = recorder.mimeType || mimeType || 'audio/webm';
          const blob = new Blob(chunks, { type });
          if (!blob.size) {
            reject(new Error('empty_audio'));
            return;
          }
          const reader = new FileReader();
          reader.onload = () => {
            resolve({
              kind: 'audio',
              audio: { dataUrl: String(reader.result || ''), mimeType: type },
            });
          };
          reader.onerror = () => reject(new Error('record_failed'));
          reader.readAsDataURL(blob);
        });
        recorder.addEventListener('error', () => {
          stopTracks();
          reject(new Error('record_failed'));
        });
        try {
          recorder.stop();
        } catch (err) {
          stopTracks();
          reject(err);
        }
      });
    },
  };
}

/**
 * @param {unknown} err
 */
function speechErrorText(err) {
  const code = `${err?.name || ''} ${err?.message || err || ''}`;
  if (code === 'mic_unavailable' || /NotAllowed|Permission|not-allowed|secure/i.test(code)) {
    return 'Microphone isn’t available. Allow the mic, or use a secure (https) page.';
  }
  if (code === 'empty_audio') return 'Didn’t catch any speech. Try again.';
  return 'Couldn’t record speech. Try again.';
}
