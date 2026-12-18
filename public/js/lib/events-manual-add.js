/**
 * Mobile "Add event" dialog. Posts into the manual calendar catalog
 * (POST /api/manual-calendar-events) and asks the list to reload.
 */

/**
 * Hand-pinned events should stay visible when city or earliest-time
 * filters would hide an event the user just typed in. Date filters still apply.
 * @param {{ source?: unknown, id?: unknown } | null | undefined} ev
 * @returns {boolean}
 */
export function isManualCalendarEvent(ev) {
  if (!ev || typeof ev !== 'object') return false;
  if (String(ev.source || '').trim().toLowerCase() === 'manual') return true;
  return String(ev.id || '').trim().startsWith('manual:');
}

/**
 * @param {unknown} value
 * @returns {string} HH:MM or ''
 */
function clockHHMM(value) {
  const m = String(value || '').trim().match(/^(\d{2}):(\d{2})(?::\d{2})?$/);
  if (!m) return '';
  return `${m[1]}:${m[2]}`;
}

/**
 * @param {string} date YYYY-MM-DD
 * @param {string} time HH:MM
 * @returns {string} ISO or ''
 */
function localDateTimeToIso(date, time) {
  const d = new Date(`${date}T${time}`);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toISOString();
}

/**
 * @param {string} raw
 * @returns {string | null} http(s) URL, '' if empty, null if invalid
 */
function optionalHttpUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * @param {string} place
 * @returns {{ venue: string | null, city: string | null }}
 */
function splitPlace(place) {
  const s = String(place || '').trim();
  if (!s) return { venue: null, city: null };
  const comma = s.lastIndexOf(',');
  if (comma > 0 && comma < s.length - 1) {
    const maybeCity = s.slice(comma + 1).trim();
    const maybeVenue = s.slice(0, comma).trim();
    if (maybeVenue && maybeCity && maybeCity.length <= 80 && !/\d{3,}/.test(maybeCity)) {
      return { venue: s.slice(0, 300), city: maybeCity.slice(0, 120) };
    }
  }
  return { venue: s.slice(0, 300), city: null };
}

/**
 * Client-side check before POST. Empty title or missing start does not submit.
 * @param {{
 *   title?: string,
 *   startDate?: string,
 *   startTime?: string,
 *   endDate?: string,
 *   endTime?: string,
 *   place?: string,
 *   url?: string,
 * }} fields
 * @returns {{ ok: true, body: { title: string, start: string, end: string | null, venue: string | null, city: string | null, url: string } } | { ok: false, error: string }}
 */
export function manualEventDraftFromFields(fields) {
  const title = String(fields?.title || '').trim();
  if (!title) return { ok: false, error: 'Add a title.' };
  const startDate = String(fields?.startDate || '').trim();
  const startTime = clockHHMM(fields?.startTime);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !startTime) {
    return { ok: false, error: 'Add a start date and time.' };
  }
  const start = localDateTimeToIso(startDate, startTime);
  if (!start) return { ok: false, error: 'Add a start date and time.' };

  const endDate = String(fields?.endDate || '').trim();
  const endTime = clockHHMM(fields?.endTime);
  const endTimeRaw = String(fields?.endTime || '').trim();
  /** @type {string | null} */
  let end = null;
  if (endDate || endTimeRaw) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate) || !endTime) {
      return { ok: false, error: 'Add an end date and time, or leave both blank.' };
    }
    end = localDateTimeToIso(endDate, endTime);
    if (!end) return { ok: false, error: 'Add an end date and time, or leave both blank.' };
    if (Date.parse(end) < Date.parse(start)) {
      return { ok: false, error: 'End is before the start.' };
    }
  }

  const url = optionalHttpUrl(fields?.url);
  if (url == null) return { ok: false, error: 'Link must be an http or https URL.' };
  const { venue, city } = splitPlace(fields?.place);
  return {
    ok: true,
    body: {
      title: title.slice(0, 500),
      start,
      end,
      venue,
      city,
      url,
    },
  };
}

/**
 * @param {string} type
 * @param {string} aria
 * @returns {HTMLInputElement}
 */
function textInput(type, aria) {
  const input = document.createElement('input');
  input.type = type;
  input.className = 'mobile-events__filter-input';
  input.autocomplete = 'off';
  input.setAttribute('aria-label', aria);
  return input;
}

/**
 * @param {{ onSaved?: (event: object | undefined) => void }} [opts]
 */
export function openManualEventAdd(opts = {}) {
  if (document.querySelector('[data-manual-event-add]')) return;

  const backdrop = document.createElement('div');
  backdrop.className = 'events-finder__modal-backdrop mobile-events__add-backdrop';
  backdrop.setAttribute('data-manual-event-add', '');

  const modal = document.createElement('div');
  modal.className = 'events-finder__modal mobile-events__add-dialog';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'mobile-events-add-title');

  const heading = document.createElement('h3');
  heading.id = 'mobile-events-add-title';
  heading.className = 'events-finder__modal-title';
  heading.textContent = 'Add event';

  const hint = document.createElement('p');
  hint.className = 'events-finder__modal-hint';
  hint.textContent = 'Title and start are required. Saved events show in this list.';

  const form = document.createElement('form');
  form.className = 'mobile-events__add-form';
  form.noValidate = true;

  const titleInput = textInput('text', 'Title');
  titleInput.required = true;
  titleInput.maxLength = 500;
  titleInput.placeholder = 'Event name';

  const startDate = textInput('date', 'Start date');
  startDate.required = true;
  const startTime = textInput('time', 'Start time');
  startTime.required = true;
  startTime.step = '60';

  const endDate = textInput('date', 'End date');
  const endTime = textInput('time', 'End time');
  endTime.step = '60';

  const placeInput = textInput('text', 'Place');
  placeInput.maxLength = 300;
  placeInput.placeholder = 'Venue, city';

  const urlInput = textInput('url', 'Link');
  urlInput.maxLength = 2000;
  urlInput.placeholder = 'https://';
  urlInput.inputMode = 'url';

  const msg = document.createElement('p');
  msg.className = 'mobile-events__add-error';
  msg.hidden = true;
  msg.setAttribute('role', 'alert');

  const actions = document.createElement('div');
  actions.className = 'events-finder__modal-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'events-finder__modal-btn';
  cancel.textContent = 'Cancel';
  const save = document.createElement('button');
  save.type = 'submit';
  save.className = 'events-finder__modal-btn events-finder__modal-btn--primary';
  save.textContent = 'Save';
  actions.append(cancel, save);

  /**
   * @param {string} labelText
   * @param {HTMLElement} control
   */
  function labeled(labelText, control) {
    const label = document.createElement('label');
    label.className = 'mobile-events__add-field';
    const span = document.createElement('span');
    span.textContent = labelText;
    label.append(span, control);
    return label;
  }

  /**
   * @param {string} labelText
   * @param {HTMLInputElement} dateEl
   * @param {HTMLInputElement} timeEl
   */
  function whenField(labelText, dateEl, timeEl) {
    const label = document.createElement('label');
    label.className = 'mobile-events__add-field';
    const span = document.createElement('span');
    span.textContent = labelText;
    const row = document.createElement('div');
    row.className = 'mobile-events__add-when';
    row.append(dateEl, timeEl);
    label.append(span, row);
    return label;
  }

  form.append(
    labeled('Title', titleInput),
    whenField('Starts', startDate, startTime),
    whenField('Ends (optional)', endDate, endTime),
    labeled('Place (optional)', placeInput),
    labeled('Link (optional)', urlInput),
    msg,
    actions,
  );
  modal.append(heading, hint, form);
  backdrop.append(modal);

  let closed = false;
  /** @type {AbortController | null} */
  let inflight = null;

  function close() {
    if (closed) return;
    closed = true;
    if (inflight) inflight.abort();
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  }

  /**
   * @param {KeyboardEvent} e
   */
  function onKey(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    close();
  }

  cancel.addEventListener('click', () => close());
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.addEventListener('keydown', onKey);

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void submit();
  });

  async function submit() {
    if (closed || save.disabled) return;
    const draft = manualEventDraftFromFields({
      title: titleInput.value,
      startDate: startDate.value,
      startTime: startTime.value,
      endDate: endDate.value,
      endTime: endTime.value,
      place: placeInput.value,
      url: urlInput.value,
    });
    if (!draft.ok) {
      msg.hidden = false;
      msg.textContent = draft.error;
      return;
    }
    save.disabled = true;
    msg.hidden = false;
    msg.textContent = 'Saving…';
    const ac = new AbortController();
    inflight = ac;
    try {
      const r = await fetch('/api/manual-calendar-events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft.body),
        signal: ac.signal,
      });
      const data = await r.json().catch(() => ({}));
      if (closed) return;
      if (!r.ok || data.ok === false) {
        msg.textContent = r.status === 404
          ? 'Saving needs a Dashbird restart. Nothing was added.'
          : (data.error || `Could not save (HTTP ${r.status}).`);
        save.disabled = false;
        return;
      }
      const saved = data.event;
      close();
      if (typeof opts.onSaved === 'function') opts.onSaved(saved);
    } catch (err) {
      if (closed || /** @type {{ name?: string }} */ (err)?.name === 'AbortError') return;
      msg.hidden = false;
      msg.textContent = 'Could not save. Check the connection and try again.';
      save.disabled = false;
    } finally {
      if (inflight === ac) inflight = null;
    }
  }

  document.body.append(backdrop);
  titleInput.focus();
}
