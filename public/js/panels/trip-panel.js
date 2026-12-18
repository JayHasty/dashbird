/**
 * Trip card: dates and a place, areas drawn on a map, then a separate events list.
 * Home events stay on their own card.
 */
import {
  createCityChecks,
  createRangeCalendar,
  normalizeLocalTime,
} from './events-filter-ui.js?v=trip-neighborhoods-1';
import { formatEventCardWhen } from '../lib/event-card-when.js';

/** @type {Promise<any> | null} */
let leafletPromise = null;

/**
 * @returns {Promise<any>}
 */
function loadLeaflet() {
  if (leafletPromise) return leafletPromise;
  leafletPromise = (async () => {
    if (!document.querySelector('link[data-dashbird-leaflet]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = '/vendor/leaflet/leaflet.css';
      link.dataset.dashbirdLeaflet = '1';
      document.head.append(link);
    }
    if (/** @type {any} */ (window).L) return /** @type {any} */ (window).L;
    await new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/vendor/leaflet/leaflet.js';
      s.async = true;
      s.onload = () => resolve(undefined);
      s.onerror = () => reject(new Error('leaflet_load_failed'));
      document.head.append(s);
    });
    const L = /** @type {any} */ (window).L;
    if (!L) throw new Error('leaflet_missing');
    return L;
  })();
  return leafletPromise;
}

/**
 * @param {string} ymd
 * @returns {Date | null}
 */
function parseYmd(ymd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/**
 * @param {string} start
 * @param {string} end
 * @returns {string}
 */
function formatRange(start, end) {
  const a = parseYmd(start);
  const b = parseYmd(end);
  if (!a || !b) return `${start} – ${end}`;
  const day = { month: 'short', day: 'numeric' };
  if (a.getFullYear() === b.getFullYear() && start !== end) {
    return `${a.toLocaleDateString(undefined, day)} – ${b.toLocaleDateString(undefined, { ...day, year: 'numeric' })}`;
  }
  const full = { ...day, year: 'numeric' };
  if (start === end) return a.toLocaleDateString(undefined, full);
  return `${a.toLocaleDateString(undefined, full)} – ${b.toLocaleDateString(undefined, full)}`;
}

/**
 * @param {string} ymd
 * @returns {string}
 */
function formatDay(ymd) {
  const d = parseYmd(ymd);
  if (!d) return String(ymd || '');
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

/**
 * @param {string} ymd
 * @param {number} days
 * @returns {string}
 */
function addDaysYmd(ymd, days) {
  const d = parseYmd(ymd);
  if (!d) return String(ymd || '');
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * @param {object} ev
 * @returns {number | null}
 */
function startMinutes(ev) {
  const s = String(ev?.start || '');
  const m = s.match(/T(\d{2}):(\d{2})/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * @param {string} text
 * @returns {HTMLButtonElement}
 */
/**
 * @param {number} lat
 * @param {number} lon
 * @param {Array<[number, number]>} ring
 */
function pointInRing(lat, lon, ring) {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const yi = Number(ring[i][0]);
    const xi = Number(ring[i][1]);
    const yj = Number(ring[j][0]);
    const xj = Number(ring[j][1]);
    if (![yi, xi, yj, xj].every(Number.isFinite)) continue;
    const intersect = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Kept events start or end on a trip day and sit inside a drawn area.
 * @param {object} ev
 * @param {object} trip
 */
/**
 * Date-only trip times are a calendar day. Parsing them as UTC midnight
 * shows the previous evening in Pacific time.
 * @param {object} ev
 */
/**
 * A bare day, or midnight UTC used as a day with no real clock time.
 * @param {unknown} value
 * @returns {string | null}
 */
function calendarDay(value) {
  const s = String(value || '').trim();
  const plain = s.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (plain) return plain[1];
  const midnight = s.match(/^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.000)?Z$/);
  return midnight ? midnight[1] : null;
}

function tripWhen(ev) {
  if (ev?.airbnb) return 'Available on Airbnb';
  const start = calendarDay(ev?.start);
  if (!start) return formatEventCardWhen(ev) || 'Date to be confirmed';
  const label = (ymd) => {
    const [year, month, day] = ymd.split('-').map(Number);
    return new Date(year, month - 1, day).toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    });
  };
  const end = calendarDay(ev?.end);
  const startLabel = label(start);
  if (!end || end === start) return startLabel;
  const span = (new Date(`${end}T00:00:00Z`) - new Date(`${start}T00:00:00Z`)) / 86400000;
  if (span > 0 && span <= 14) return `${startLabel} – ${label(end)}`;
  return startLabel;
}

function eventOnTrip(ev, trip) {
  if (ev?.online || ev?.isOnline) return false;
  const where = `${ev?.venue || ''} ${ev?.location || ''}`.trim();
  if (/^(online|virtual|zoom|livestream|live stream)(\s+event)?$/i.test(where)) return false;
  const start = String(ev?.start || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return false;
  const endRaw = String(ev?.end || '').slice(0, 10);
  const end = /^\d{4}-\d{2}-\d{2}$/.test(endRaw) ? endRaw : start;
  if (end < trip.startDate || start > trip.endDate) return false;
  if (ev?.airbnb || ev?.pinned) return true;
  const lat = Number(ev?.lat);
  const lon = Number(ev?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  const rings = Array.isArray(trip?.polygons) ? trip.polygons : [];
  return rings.some((poly) => pointInRing(lat, lon, poly?.ring));
}

function button(text, className) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = text;
  return btn;
}

/**
 * @param {HTMLElement} root
 * @param {{ showHeading?: boolean }} [opts]
 */
export function mountTripPanel(root, opts = {}) {
  if (!root) return;
  root.replaceChildren();
  root.classList.add('events-finder', 'trip-panel');

  if (opts.showHeading) {
    const heading = document.createElement('h2');
    heading.className = 'trip-panel__home-label';
    heading.textContent = 'Trip';
    root.append(heading);
  }

  const statusEl = document.createElement('p');
  statusEl.className = 'events-finder__msg trip-panel__status';
  statusEl.hidden = true;

  const body = document.createElement('div');
  body.className = 'trip-panel__body';
  root.append(statusEl, body);

  /** @type {{ today: string, trips: object[] } | null} */
  let payload = null;
  /** @type {string | null} */
  let selectedId = null;
  /** @type {ReturnType<typeof setInterval> | null} */
  let pollTimer = null;
  let paintPending = false;
  /** Switch to the Trip tab after Yes or adding a trip. */
  let preferTripRail = false;
  /** Keep the Trip tab up while adding the first trip. */
  let railForced = false;
  let railHasTrip = false;
  /** @type {{ tripId: string, backdrop: HTMLElement, list: HTMLElement, note: HTMLElement, highlightId: string | null, onKey: ((e: KeyboardEvent) => void) | null } | null} */
  let sitesDialog = null;

  const homeTab = document.getElementById('events-rail-tab-home');
  const tripTab = document.getElementById('events-rail-tab-trip');
  const addTripBtn = document.getElementById('events-rail-add-trip');

  /**
   * @param {'home' | 'trip'} which
   */
  function showEventsRail(which) {
    const homePane = document.getElementById('mount-events-finder');
    const tripPane = document.getElementById('mount-trip');
    const expand = document.getElementById('events-finder-expand');
    const tripOn = which === 'trip';
    if (tripOn && homePane?.classList.contains('events-finder--expanded') && expand instanceof HTMLButtonElement) {
      expand.click();
    }
    if (homePane) homePane.hidden = tripOn;
    if (tripPane) tripPane.hidden = !tripOn;
    if (homeTab) {
      homeTab.classList.toggle('events-rail-tabs__tab--active', !tripOn);
      homeTab.setAttribute('aria-selected', tripOn ? 'false' : 'true');
    }
    if (tripTab) {
      tripTab.classList.toggle('events-rail-tabs__tab--active', tripOn);
      tripTab.setAttribute('aria-selected', tripOn ? 'true' : 'false');
    }
    if (expand instanceof HTMLButtonElement) expand.hidden = tripOn;
  }

  /**
   * @param {boolean} hasTrip
   */
  function syncEventsRail(hasTrip) {
    if (!tripTab || !homeTab) return;
    railHasTrip = hasTrip;
    if (hasTrip) railForced = false;
    const showTab = hasTrip || railForced;
    tripTab.hidden = !showTab;
    if (addTripBtn) addTripBtn.hidden = showTab;
    homeTab.classList.toggle('events-rail-tabs__tab--solo', !showTab);
    if (!showTab) {
      showEventsRail('home');
      return;
    }
    if (preferTripRail) {
      preferTripRail = false;
      showEventsRail('trip');
    }
  }

  homeTab?.addEventListener('click', () => {
    preferTripRail = false;
    if (!railHasTrip) railForced = false;
    showEventsRail('home');
    if (!railHasTrip) syncEventsRail(false);
  });
  tripTab?.addEventListener('click', () => showEventsRail('trip'));
  addTripBtn?.addEventListener('click', () => {
    railForced = true;
    preferTripRail = true;
    syncEventsRail(false);
  });

  function setStatus(text, isError) {
    statusEl.hidden = !text;
    statusEl.textContent = text || '';
    statusEl.classList.toggle('events-finder__msg--err', Boolean(isError));
  }

  /**
   * @param {boolean} [force]
   */
  async function load(force = false) {
    const res = await fetch('/api/trips', { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      setStatus(data.error || 'Could not load trips.', true);
      return;
    }
    payload = data;
    paint(force);
    const running = (data.trips || []).some((t) => t.researchStatus === 'running');
    if (running && !pollTimer) {
      pollTimer = setInterval(() => {
        void load().catch(() => {});
      }, 4000);
    }
    if (!running && pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  /**
   * @param {string} url
   * @param {RequestInit} [init]
   */
  async function send(url, init) {
    const res = await fetch(url, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || 'Something went wrong.');
    }
    return data;
  }

  /**
   * @param {boolean} [force]
   */
  function paint(force = false) {
    const activeEl = document.activeElement;
    if (!force && activeEl instanceof HTMLElement && body.contains(activeEl) && activeEl !== body) {
      paintPending = true;
      return;
    }
    paintPending = false;
    body.replaceChildren();
    const today = payload?.today || '';
    const trips = Array.isArray(payload?.trips) ? payload.trips : [];
    const drafts = trips.filter((t) => t.status === 'draft');
    const open = trips.filter((t) => t.status !== 'draft' && t.status !== 'ended' && t.endDate >= today);
    open.sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));
    const ended = trips.filter((t) => t.status === 'ended');
    if (!selectedId || !open.some((t) => t.id === selectedId)) {
      const current = open.find((t) => t.startDate <= today) || open[0] || null;
      selectedId = current?.id || null;
    }
    const selected = open.find((t) => t.id === selectedId) || null;
    syncEventsRail(open.length > 0 || ended.length > 0);

    const askHost = document.getElementById('mount-trip-ask');
    if (askHost) {
      askHost.replaceChildren();
      askHost.hidden = drafts.length === 0;
      for (const draft of drafts) askHost.append(renderAskBar(draft));
    } else {
      for (const draft of drafts) body.append(renderDraft(draft));
    }

    if (open.length > 1) {
      const picker = document.createElement('label');
      picker.className = 'trip-panel__picker';
      const pickerLabel = document.createElement('span');
      pickerLabel.textContent = 'Trip';
      const select = document.createElement('select');
      select.className = 'events-finder__input';
      for (const trip of open) {
        const opt = document.createElement('option');
        opt.value = trip.id;
        opt.textContent = `${trip.place} · ${formatRange(trip.startDate, trip.endDate)}`;
        opt.selected = trip.id === selectedId;
        select.append(opt);
      }
      select.addEventListener('change', () => {
        selectedId = select.value;
        paint();
      });
      picker.append(pickerLabel, select);
      body.append(picker);
    }

    if (selected) body.append(renderOpenTrip(selected));
    else if (!drafts.length) {
      const empty = document.createElement('p');
      empty.className = 'trip-panel__empty';
      empty.textContent = 'Add a trip when you are traveling. Mail will ask before it adds one.';
      body.append(empty);
    }

    body.append(renderAddForm());

    if (ended.length) {
      const past = document.createElement('details');
      past.className = 'trip-panel__past';
      const summary = document.createElement('summary');
      summary.textContent = 'Saved trip searches';
      past.append(summary);
      for (const trip of ended) past.append(renderEnded(trip));
      body.append(past);
    }
    fillSitesDialog();
  }

  /**
   * @param {object} draft
   */
  function draftAnswerButtons(draft) {
    const yes = button('Yes', 'trip-ask__yes');
    const no = button('No', 'trip-ask__no');
    yes.addEventListener('click', () => {
      void (async () => {
        yes.disabled = true;
        no.disabled = true;
        try {
          const data = await send(`/api/trips/${draft.id}/confirm`, {
            method: 'POST',
            body: JSON.stringify({
              place: draft.place,
              startDate: draft.startDate,
              endDate: draft.endDate,
            }),
          });
          preferTripRail = true;
          await load(true);
          if (data.trip) openMap(data.trip);
        } catch (e) {
          setStatus(e?.message || 'Could not confirm that trip.', true);
          yes.disabled = false;
          no.disabled = false;
        }
      })();
    });
    no.addEventListener('click', () => {
      yes.disabled = true;
      no.disabled = true;
      void send(`/api/trips/${draft.id}/dismiss`, { method: 'POST', body: '{}' })
        .then(() => load(true))
        .catch((e) => {
          setStatus(e?.message || 'Could not dismiss that trip.', true);
          yes.disabled = false;
          no.disabled = false;
        });
    });
    return { yes, no };
  }

  /**
   * Highlighted question under Home → Filters on the desktop events card.
   * @param {object} draft
   */
  function renderAskBar(draft) {
    const bar = document.createElement('div');
    bar.className = 'trip-ask__bar';
    const where = String(draft.label || draft.city || draft.place || 'somewhere').split(',')[0].trim();
    const question = document.createElement('p');
    question.className = 'trip-ask__q';
    question.textContent = `Going on a trip to ${where}?`;
    const when = document.createElement('p');
    when.className = 'trip-ask__when';
    when.textContent = formatRange(draft.startDate, draft.endDate);
    const actions = document.createElement('div');
    actions.className = 'trip-ask__actions';
    const { yes, no } = draftAnswerButtons(draft);
    actions.append(yes, no);
    bar.append(question, when, actions);
    return bar;
  }

  /**
   * @param {object} draft
   */
  function renderDraft(draft) {
    const card = document.createElement('article');
    card.className = 'trip-panel__draft';
    const where = String(draft.label || draft.city || draft.place || 'somewhere').split(',')[0].trim();
    const title = document.createElement('p');
    title.className = 'trip-panel__draft-title';
    title.textContent = `Going on a trip to ${where}?`;
    const when = document.createElement('p');
    when.className = 'trip-panel__when';
    when.textContent = formatRange(draft.startDate, draft.endDate);
    card.append(title, when);
    if (draft.summary) {
      const sum = document.createElement('p');
      sum.className = 'trip-panel__summary';
      sum.textContent = draft.summary;
      card.append(sum);
    }
    const row = document.createElement('div');
    row.className = 'trip-panel__row';
    const { yes, no } = draftAnswerButtons(draft);
    row.append(yes, no);
    card.append(row);
    return card;
  }

  function renderAddForm() {
    const details = document.createElement('details');
    details.className = 'trip-panel__add';
    const openTrips = (payload?.trips || []).some((t) => t.status === 'active');
    if (!openTrips) details.open = true;
    const summary = document.createElement('summary');
    summary.textContent = 'Add a trip';
    const form = document.createElement('form');
    form.className = 'trip-panel__form';
    const place = document.createElement('input');
    place.className = 'events-finder__input';
    place.placeholder = 'City or neighborhood';
    place.required = true;
    place.setAttribute('aria-label', 'Where');
    const dates = document.createElement('div');
    dates.className = 'trip-panel__dates';
    const start = document.createElement('input');
    start.type = 'date';
    start.required = true;
    start.className = 'events-finder__input';
    start.setAttribute('aria-label', 'From');
    const end = document.createElement('input');
    end.type = 'date';
    end.required = true;
    end.className = 'events-finder__input';
    end.setAttribute('aria-label', 'To');
    dates.append(start, end);
    const submit = button('Add trip', 'events-finder__view-toggle trip-panel__primary');
    submit.type = 'submit';
    form.append(place, dates, submit);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void (async () => {
        submit.disabled = true;
        setStatus('', false);
        try {
          const data = await send('/api/trips', {
            method: 'POST',
            body: JSON.stringify({
              place: place.value.trim(),
              startDate: start.value,
              endDate: end.value,
            }),
          });
          preferTripRail = true;
          await load(true);
          if (data.trip) openMap(data.trip);
        } catch (err) {
          setStatus(err?.message || 'Could not add that trip.', true);
          submit.disabled = false;
        }
      })();
    });
    details.append(summary, form);
    return details;
  }

  /**
   * @param {object} trip
   */
  function renderOpenTrip(trip) {
    const wrap = document.createElement('div');
    wrap.className = 'trip-panel__open';
    const head = document.createElement('div');
    head.className = 'trip-panel__head';
    const title = document.createElement('p');
    title.className = 'trip-panel__title';
    title.textContent = trip.place;
    const when = document.createElement('p');
    when.className = 'trip-panel__when';
    when.textContent = formatRange(trip.startDate, trip.endDate);
    const remove = button('Remove', 'events-finder__view-toggle');
    remove.addEventListener('click', () => {
      if (!window.confirm(`Remove the ${trip.place} trip? The saved event sites go with it.`)) return;
      void send(`/api/trips/${trip.id}/dismiss`, { method: 'POST', body: '{}' })
        .then(() => load(true))
        .catch((e) => setStatus(e?.message || 'Could not remove that trip.', true));
    });
    head.append(title, when, remove);
    wrap.append(head);

    if (trip.researchMessage) {
      const msg = document.createElement('p');
      msg.className = 'trip-panel__summary';
      msg.textContent = trip.researchMessage;
      wrap.append(msg);
    }
    if (trip.researchError && trip.researchStatus === 'error') {
      const err = document.createElement('p');
      err.className = 'events-finder__msg events-finder__msg--err';
      err.textContent = trip.researchError;
      wrap.append(err);
    }

    const reminder = renderWhatsappReminder(trip);
    if (reminder) wrap.append(reminder);

    const events = (Array.isArray(trip.events) ? trip.events : []).filter((ev) => eventOnTrip(ev, trip));
    wrap.append(renderEventBrowser(events, trip));
    return wrap;
  }

  /**
   * @param {object} trip
   * @returns {HTMLElement | null}
   */
  function renderWhatsappReminder(trip) {
    const wa = trip?.whatsappScrape;
    if (!wa || typeof wa !== 'object') return null;
    const remindOn = String(wa.remindOn || '').slice(0, 10);
    const remindUntil = String(wa.remindUntil || '').slice(0, 10);
    const cadenceDays = Math.max(1, Number(wa.cadenceDays) || 1);
    const scrapeFrom = String(wa.scrapeFromDate || '').slice(0, 10);
    if (!remindOn && !scrapeFrom) return null;
    if (remindOn && wa.dismissedForDate === remindOn) return null;

    const today = String(payload?.today || new Date().toISOString().slice(0, 10)).slice(0, 10);
    if (remindUntil && !remindOn && today > remindUntil) return null;
    const due = Boolean(remindOn && today >= remindOn && (!remindUntil || today <= remindUntil));
    const baseNext = remindOn && remindOn > today ? remindOn : today;
    const nextCandidate = addDaysYmd(baseNext, cadenceDays);
    const nextRemindOn = remindUntil && nextCandidate <= remindUntil ? nextCandidate : null;

    const box = document.createElement('div');
    box.className = `trip-panel__reminder${due ? ' trip-panel__reminder--due' : ''}`;

    const head = document.createElement('p');
    head.className = 'trip-panel__draft-title';
    const rangeTail = remindUntil ? ` · daily thru ${formatDay(remindUntil)}` : '';
    head.textContent = due
      ? `WhatsApp scrape due (${formatDay(remindOn)})${rangeTail}`
      : remindOn
        ? `WhatsApp reminder · ${formatDay(remindOn)}${rangeTail}`
        : 'WhatsApp scrape checkpoint';

    const copy = document.createElement('p');
    copy.className = 'trip-panel__summary';
    copy.textContent = wa.note
      || (scrapeFrom
        ? `Next scrape: check PR WhatsApp groups from ${formatDay(scrapeFrom)} onward.`
        : 'Check PR WhatsApp groups for new trip events.');

    box.append(head, copy);

    const groups = Array.isArray(wa.groups) ? wa.groups : [];
    if (groups.length) {
      const details = document.createElement('details');
      details.className = 'trip-panel__reminder-details';
      const summary = document.createElement('summary');
      summary.textContent = `Where we left off (${groups.length} chats · from ${scrapeFrom ? formatDay(scrapeFrom) : 'last check'})`;
      const list = document.createElement('ul');
      list.className = 'trip-panel__site-list';
      for (const g of groups) {
        const li = document.createElement('li');
        const parts = [g.name];
        if (g.lastMessageAt) parts.push(`last msg ${g.lastMessageAt}`);
        if (g.lastNote) parts.push(g.lastNote);
        li.textContent = parts.join(' — ');
        list.append(li);
      }
      details.append(summary, list);
      box.append(details);
    }

    const actions = document.createElement('div');
    actions.className = 'trip-panel__row';
    const doneBtn = button('Mark scraped today', 'events-finder__view-toggle trip-panel__primary');
    doneBtn.addEventListener('click', () => {
      doneBtn.disabled = true;
      const nextNote = nextRemindOn
        ? `Scraped through ${formatDay(today)}. Next scrape (${formatDay(nextRemindOn)}) starts from ${formatDay(today)} onward (thru ${formatDay(remindUntil)}).`
        : `Scraped through ${formatDay(today)} (final trip scrape complete).`;
      void send(`/api/trips/${encodeURIComponent(trip.id)}/whatsapp-scrape`, {
        method: 'PATCH',
        body: JSON.stringify({
          lastScrapedAt: new Date().toISOString(),
          scrapeFromDate: today,
          remindOn: nextRemindOn,
          dismissedForDate: null,
          note: nextNote,
        }),
      })
        .then(() => load(true))
        .catch((e) => {
          setStatus(e?.message || 'Could not update checkpoint.', true);
          doneBtn.disabled = false;
        });
    });
    actions.append(doneBtn);

    if (remindOn && nextRemindOn) {
      const skipBtn = button('Skip today', 'events-finder__view-toggle');
      skipBtn.addEventListener('click', () => {
        skipBtn.disabled = true;
        void send(`/api/trips/${encodeURIComponent(trip.id)}/whatsapp-scrape`, {
          method: 'PATCH',
          body: JSON.stringify({
            remindOn: nextRemindOn,
            dismissedForDate: null,
          }),
        })
          .then(() => load(true))
          .catch((e) => {
            setStatus(e?.message || 'Could not reschedule reminder.', true);
            skipBtn.disabled = false;
          });
      });
      actions.append(skipBtn);
    }

    if (remindOn) {
      const stopBtn = button(nextRemindOn ? 'Stop reminders' : 'Dismiss', 'events-finder__view-toggle');
      stopBtn.addEventListener('click', () => {
        stopBtn.disabled = true;
        void send(`/api/trips/${encodeURIComponent(trip.id)}/whatsapp-scrape`, {
          method: 'PATCH',
          body: JSON.stringify({ remindOn: null, dismissedForDate: remindOn }),
        })
          .then(() => load(true))
          .catch((e) => {
            setStatus(e?.message || 'Could not dismiss reminder.', true);
            stopBtn.disabled = false;
          });
      });
      actions.append(stopBtn);
    }

    box.append(actions);
    return box;
  }

  /**
   * @param {string} id
   * @param {HTMLButtonElement} searchBtn
   */
  async function startSearch(id, searchBtn) {
    searchBtn.disabled = true;
    setStatus('Looking up events…', false);
    try {
      await send(`/api/trips/${id}/search`, { method: 'POST', body: '{}' });
      setStatus('', false);
      await load(true);
    } catch (e) {
      setStatus(e?.message || 'Could not search.', true);
      searchBtn.disabled = false;
    }
  }

  /**
   * @param {string} id
   * @param {HTMLButtonElement} igBtn
   */
  async function startInstagramScan(id, igBtn) {
    igBtn.disabled = true;
    setStatus('Scanning Instagram flyers…', false);
    try {
      await send(`/api/trips/${id}/instagram`, { method: 'POST', body: '{}' });
      setStatus('', false);
      await load(true);
    } catch (e) {
      setStatus(e?.message || 'Could not scan Instagram flyers.', true);
      igBtn.disabled = false;
    }
  }

  /**
   * @param {string} id
   * @returns {object | null}
   */
  function tripById(id) {
    return (payload?.trips || []).find((t) => t.id === id) || null;
  }

  function closeSitesWindow() {
    if (!sitesDialog) return;
    if (sitesDialog.onKey) document.removeEventListener('keydown', sitesDialog.onKey);
    sitesDialog.backdrop.remove();
    sitesDialog = null;
  }

  /**
   * @param {string | null | undefined} iso
   * @returns {string}
   */
  function formatCheckedAt(iso) {
    if (!iso) return 'Not checked yet';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return 'Not checked yet';
    return `Last checked ${d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })}`;
  }

  /**
   * Count events currently saved on the trip for a given site/source.
   * @param {object} trip
   * @param {object} site
   * @returns {number}
   */
  function countEventsForSite(trip, site) {
    const events = Array.isArray(trip?.events) ? trip.events : [];
    let live = 0;
    for (const ev of events) {
      if (site.id && ev?.platformId === site.id) {
        live += 1;
      } else if (!ev?.platformId && ev?.source && site.name && String(ev.source).toLowerCase() === String(site.name).toLowerCase()) {
        live += 1;
      }
    }
    const stored = Number(site?.eventCount);
    return Math.max(live, Number.isFinite(stored) && stored > 0 ? Math.round(stored) : 0);
  }

  function fillSitesDialog() {
    if (!sitesDialog) return;
    const trip = tripById(sitesDialog.tripId);
    if (!trip || trip.status === 'ended') {
      closeSitesWindow();
      return;
    }
    const running = trip.researchStatus === 'running';
    const hasAreas = Array.isArray(trip.polygons) && trip.polygons.length > 0;
    const canSearch = hasAreas && !running;
    const allEvents = Array.isArray(trip.events) ? trip.events : [];
    const platforms = Array.isArray(trip.platforms) ? trip.platforms : [];

    if (sitesDialog.searchBtn) {
      sitesDialog.searchBtn.hidden = !hasAreas;
      sitesDialog.searchBtn.disabled = !canSearch;
      sitesDialog.searchBtn.textContent = running ? 'Searching…' : 'Refresh all web sites';
    }
    if (sitesDialog.totals) {
      const lastAll = trip.lastSearchAt ? formatCheckedAt(trip.lastSearchAt) : 'Not refreshed together yet';
      sitesDialog.totals.textContent = `${allEvents.length} total event${allEvents.length === 1 ? '' : 's'} saved · ${platforms.length} web source${platforms.length === 1 ? '' : 's'} · ${lastAll}`;
    }
    sitesDialog.note.textContent = trip.researchMessage || '';
    sitesDialog.note.hidden = !sitesDialog.note.textContent;
    sitesDialog.list.replaceChildren();

    // 1. Featured row: Instagram flyers (automated server-side scan with stop-date cutoff)
    {
      const ig = trip.instagramScan && typeof trip.instagramScan === 'object' ? trip.instagramScan : null;
      const igEventsLive = allEvents.filter((ev) => ev?.instagram || /^instagram\b/i.test(String(ev?.source || ''))).length;
      const igCount = Math.max(igEventsLive, Number(ig?.eventsAdded) || 0);
      const today = String(payload?.today || '');
      const stopAfter = String(ig?.stopAfter || trip.startDate || '');
      const pastCutoff = Boolean(today && stopAfter && today > stopAfter);

      const row = document.createElement('div');
      row.className = 'trip-panel__site-row trip-panel__site-row--special';
      const copy = document.createElement('div');
      copy.className = 'trip-panel__site-copy';
      const nameRow = document.createElement('div');
      nameRow.className = 'trip-panel__site-name';
      const title = document.createElement('span');
      title.className = 'trip-panel__site-title';
      title.textContent = 'Instagram flyers';
      const count = document.createElement('span');
      count.className = `trip-panel__site-count${igCount > 0 ? ' trip-panel__site-count--has' : ''}`;
      count.textContent = `${igCount} event${igCount === 1 ? '' : 's'}`;
      nameRow.append(title, count);
      copy.append(nameRow);

      const meta = document.createElement('p');
      meta.className = 'trip-panel__site-meta';
      const metaBits = [formatCheckedAt(ig?.lastRunAt)];
      if (stopAfter) metaBits.push(`Auto-stops after ${formatDay(stopAfter)}`);
      if (ig?.fromCache) metaBits.push('24h cache ($0)');
      else if (typeof ig?.lastChargeUsd === 'number') metaBits.push(`$${ig.lastChargeUsd.toFixed(2)} Apify`);
      meta.textContent = metaBits.join(' · ');
      copy.append(meta);

      const mem = sitesDialog.cityMemory;
      if (mem) {
        const why = document.createElement('p');
        why.className = 'trip-panel__note';
        const areaList = Array.isArray(mem.coveredAreas) && mem.coveredAreas.length
          ? ` (${mem.coveredAreas.join(', ')})`
          : '';
        why.textContent = mem.hasMemory
          ? `Saved ${mem.slug}${areaList}: ${mem.activeHandles + mem.collabHandles} IG handles (${mem.skippedHandles} blocked skipped).`
          : `New city — will discover local IG venues and save them for next time.`;
        copy.append(why);
      }

      const igBtn = button(
        running
          ? 'Scanning…'
          : pastCutoff
            ? 'Stopped'
            : ig?.lastRunAt
              ? 'Re-run'
              : 'Run now',
        'events-finder__view-toggle trip-panel__primary',
      );
      igBtn.disabled = !canSearch || pastCutoff;
      igBtn.title = pastCutoff
        ? `Lead-up scan stopped after ${stopAfter}`
        : 'Scan local Instagram venue flyers via Apify (capped at $0.35) + free vision OCR';
      igBtn.addEventListener('click', () => void startInstagramScan(trip.id, igBtn));

      row.append(copy, igBtn);
      sitesDialog.list.append(row);
    }

    // 2. Featured row: WhatsApp groups (manual / no-API source reminder)
    {
      const wa = trip.whatsappScrape && typeof trip.whatsappScrape === 'object' ? trip.whatsappScrape : null;
      const waEventsCount = allEvents.filter((ev) => /whatsapp/i.test(String(ev?.source || ''))).length;
      const today = String(payload?.today || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const remindOn = String(wa?.remindOn || '').slice(0, 10);
      const scrapeFrom = String(wa?.scrapeFromDate || '').slice(0, 10);
      const due = Boolean(remindOn && today >= remindOn && wa?.dismissedForDate !== remindOn);

      const row = document.createElement('div');
      row.className = `trip-panel__site-row trip-panel__site-row--manual${due ? ' trip-panel__site-row--due' : ''}`;
      const copy = document.createElement('div');
      copy.className = 'trip-panel__site-copy';
      const nameRow = document.createElement('div');
      nameRow.className = 'trip-panel__site-name';
      const title = document.createElement('span');
      title.className = 'trip-panel__site-title';
      title.textContent = 'WhatsApp groups (manual)';
      const count = document.createElement('span');
      count.className = `trip-panel__site-count${waEventsCount > 0 ? ' trip-panel__site-count--has' : ''}`;
      count.textContent = `${waEventsCount} event${waEventsCount === 1 ? '' : 's'}`;
      nameRow.append(title, count);
      copy.append(nameRow);

      const meta = document.createElement('p');
      meta.className = 'trip-panel__site-meta';
      const waBits = [formatCheckedAt(wa?.lastScrapedAt)];
      if (remindOn) waBits.push(due ? `Check due (${formatDay(remindOn)})` : `Next check ${formatDay(remindOn)}`);
      else if (scrapeFrom) waBits.push(`Resume from ${formatDay(scrapeFrom)}`);
      meta.textContent = waBits.join(' · ');
      copy.append(meta);

      const why = document.createElement('p');
      why.className = 'trip-panel__note';
      const groupNames = Array.isArray(wa?.groups) ? wa.groups.map((g) => g?.name).filter(Boolean) : [];
      why.textContent = wa?.note
        || (groupNames.length
          ? `Dashbird cannot access WhatsApp directly. Check: ${groupNames.join(', ')}.`
          : 'Dashbird cannot access WhatsApp directly — check your local trip groups manually and mark checked here.');
      copy.append(why);

      const waBtn = button('Mark checked', 'events-finder__view-toggle');
      waBtn.title = 'Record that you manually checked WhatsApp groups today';
      waBtn.addEventListener('click', () => {
        waBtn.disabled = true;
        const remindUntil = String(wa?.remindUntil || '').slice(0, 10);
        const cadence = Math.max(1, Number(wa?.cadenceDays) || 1);
        const candidateNext = addDaysYmd(today, cadence);
        const nextRemindOn = remindUntil && candidateNext && candidateNext <= remindUntil ? candidateNext : null;
        const nextNote = nextRemindOn
          ? `Checked through ${formatDay(today)}. Next check (${formatDay(nextRemindOn)}) starts from ${formatDay(today)} onward (thru ${formatDay(remindUntil)}).`
          : `Checked manually through ${formatDay(today)}. Next check starts from ${formatDay(today)} onward.`;
        void send(`/api/trips/${encodeURIComponent(trip.id)}/whatsapp-scrape`, {
          method: 'PATCH',
          body: JSON.stringify({
            lastScrapedAt: new Date().toISOString(),
            scrapeFromDate: today,
            remindOn: nextRemindOn,
            dismissedForDate: null,
            note: nextNote,
          }),
        })
          .then(() => load(true))
          .catch((e) => {
            setStatus(e?.message || 'Could not update WhatsApp checkpoint.', true);
            waBtn.disabled = false;
          });
      });
      row.append(copy, waBtn);
      sitesDialog.list.append(row);
    }

    // 3. Web calendars, ticketing platforms, and venue sites
    if (!platforms.length) {
      const empty = document.createElement('p');
      empty.className = 'trip-panel__note';
      empty.textContent = 'No web event sites yet. Add one below or run a search.';
      sitesDialog.list.append(empty);
    }
    for (const site of platforms) {
      const row = document.createElement('div');
      row.className = 'trip-panel__site-row';
      if (site.id === sitesDialog.highlightId) row.classList.add('trip-panel__site-row--new');
      const copy = document.createElement('div');
      copy.className = 'trip-panel__site-copy';
      const nameRow = document.createElement('div');
      nameRow.className = 'trip-panel__site-name';
      const link = document.createElement('a');
      link.href = site.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = site.name || site.url;
      const n = countEventsForSite(trip, site);
      const count = document.createElement('span');
      count.className = `trip-panel__site-count${n > 0 ? ' trip-panel__site-count--has' : ''}`;
      count.textContent = `${n} event${n === 1 ? '' : 's'}`;
      count.setAttribute('aria-label', `${n} event${n === 1 ? '' : 's'}`);
      nameRow.append(link, count);
      copy.append(nameRow);

      const meta = document.createElement('p');
      meta.className = 'trip-panel__site-meta';
      meta.textContent = formatCheckedAt(site.lastSearchedAt);
      copy.append(meta);

      if (site.why) {
        const why = document.createElement('p');
        why.className = 'trip-panel__note';
        why.textContent = site.why;
        copy.append(why);
      }
      const isNew = site.id === sitesDialog.highlightId;
      const searchBtn = button(
        running ? 'Searching…' : isNew ? 'Run now' : site.lastSearchedAt ? 'Re-run' : 'Run now',
        'events-finder__view-toggle',
      );
      searchBtn.disabled = !canSearch;
      searchBtn.addEventListener('click', () => {
        void (async () => {
          searchBtn.disabled = true;
          searchBtn.textContent = 'Searching…';
          try {
            await send(`/api/trips/${trip.id}/sites/${site.id}/search`, { method: 'POST', body: '{}' });
            await load(true);
          } catch (e) {
            setStatus(e?.message || 'Could not search that site.', true);
            searchBtn.disabled = false;
            searchBtn.textContent = site.lastSearchedAt ? 'Re-run' : 'Run now';
          }
        })();
      });
      row.append(copy, searchBtn);
      sitesDialog.list.append(row);
    }
    if (sitesDialog.highlightId) {
      const fresh = sitesDialog.list.querySelector('.trip-panel__site-row--new button');
      if (fresh instanceof HTMLElement) fresh.focus();
      sitesDialog.highlightId = null;
    }
  }

  /**
   * @param {string} tripId
   */
  function openSitesWindow(tripId) {
    const trip = tripById(tripId);
    if (!trip) return;
    if (sitesDialog?.tripId === tripId) {
      sitesDialog.backdrop.querySelector('input')?.focus();
      return;
    }
    closeSitesWindow();

    const backdrop = document.createElement('div');
    backdrop.className = 'events-finder__map-backdrop';
    const shell = document.createElement('div');
    shell.className = 'events-finder__map-window trip-panel__sites-window';
    shell.setAttribute('role', 'dialog');
    shell.setAttribute('aria-modal', 'true');
    shell.setAttribute('aria-label', 'Event sources');

    const bar = document.createElement('div');
    bar.className = 'events-finder__map-window-bar';
    const title = document.createElement('h2');
    title.className = 'events-finder__map-window-title';
    title.textContent = 'Event sources';
    const close = button('Close', 'events-finder__map-window-close');
    close.setAttribute('aria-label', 'Close event sources');
    bar.append(title, close);

    const panel = document.createElement('div');
    panel.className = 'trip-panel__sites-body';
    const totals = document.createElement('p');
    totals.className = 'trip-panel__sites-totals';
    const note = document.createElement('p');
    note.className = 'trip-panel__summary';
    const searchBtn = button('Refresh all web sites', 'events-finder__view-toggle trip-panel__primary');
    searchBtn.addEventListener('click', () => void startSearch(tripId, searchBtn));
    const topBar = document.createElement('div');
    topBar.className = 'trip-panel__sites-topbar';
    topBar.append(totals, searchBtn);
    const list = document.createElement('div');
    list.className = 'trip-panel__sites-list';

    const form = document.createElement('form');
    form.className = 'trip-panel__sites-add';
    const urlInput = document.createElement('input');
    urlInput.className = 'events-finder__input';
    urlInput.type = 'text';
    urlInput.required = true;
    urlInput.placeholder = 'https://…';
    urlInput.setAttribute('aria-label', 'Site link');
    const nameInput = document.createElement('input');
    nameInput.className = 'events-finder__input';
    nameInput.type = 'text';
    nameInput.placeholder = 'Name (optional)';
    nameInput.setAttribute('aria-label', 'Site name');
    const addBtn = button('Add source', 'events-finder__view-toggle trip-panel__primary');
    addBtn.type = 'submit';
    form.append(urlInput, nameInput, addBtn);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void (async () => {
        addBtn.disabled = true;
        try {
          const data = await send(`/api/trips/${tripId}/sites`, {
            method: 'POST',
            body: JSON.stringify({ url: urlInput.value, name: nameInput.value }),
          });
          urlInput.value = '';
          nameInput.value = '';
          if (sitesDialog) sitesDialog.highlightId = data.platform?.id || null;
          await load(true);
        } catch (err) {
          setStatus(err?.message || 'Could not add that site.', true);
        } finally {
          addBtn.disabled = false;
        }
      })();
    });

    panel.append(topBar, note, list, form);
    shell.append(bar, panel);
    backdrop.append(shell);
    document.body.append(backdrop);

    /**
     * @param {KeyboardEvent} e
     */
    function onKey(e) {
      if (e.key === 'Escape') closeSitesWindow();
    }
    function shut() {
      closeSitesWindow();
    }
    document.addEventListener('keydown', onKey);
    close.addEventListener('click', shut);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) shut();
    });
    sitesDialog = {
      tripId,
      backdrop,
      list,
      note,
      totals,
      searchBtn,
      cityMemory: null,
      highlightId: null,
      onKey,
    };
    fillSitesDialog();
    panel.scrollTop = 0;
    void fetch(`/api/trips/${encodeURIComponent(tripId)}/city-memory`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((mem) => {
        if (mem?.ok && sitesDialog?.tripId === tripId) {
          sitesDialog.cityMemory = mem;
          fillSitesDialog();
        }
      })
      .catch(() => {});
  }

  /**
   * @param {object[]} platforms
   */
  function renderPlatforms(platforms) {
    const box = document.createElement('div');
    box.className = 'trip-panel__sites';
    const label = document.createElement('p');
    label.className = 'events-finder__label';
    label.textContent = 'Event sites';
    const list = document.createElement('ul');
    list.className = 'trip-panel__site-list';
    for (const site of platforms) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = site.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = site.name;
      item.append(link);
      if (site.why) {
        const why = document.createElement('span');
        why.textContent = ` — ${site.why}`;
        item.append(why);
      }
      list.append(item);
    }
    box.append(label, list);
    return box;
  }

  /**
   * @param {object[]} events
   * @param {object} trip
   */
  function renderEventBrowser(events, trip) {
    const browser = document.createElement('div');
    browser.className = 'trip-panel__browser';

    const toolbar = document.createElement('div');
    toolbar.className = 'events-finder__toolbar';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'events-finder__toggle';
    toggle.setAttribute('aria-expanded', 'false');
    const toggleLabel = document.createElement('span');
    toggleLabel.className = 'events-finder__toggle-label';
    toggleLabel.textContent = 'Filters';
    const toggleArrow = document.createElement('span');
    toggleArrow.className = 'events-finder__toggle-arrow';
    toggleArrow.setAttribute('aria-hidden', 'true');
    toggle.append(toggleLabel, toggleArrow);
    const filters = document.createElement('div');
    filters.className = 'events-finder__filters';
    filters.hidden = true;
    toggle.addEventListener('click', () => {
      const open = filters.hidden;
      filters.hidden = !open;
      toggle.classList.toggle('events-finder__toggle--open', open);
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    toolbar.append(toggle);
    browser.append(toolbar, filters);

    const siteCount = (Array.isArray(trip.platforms) ? trip.platforms.length : 0) + 2;
    const sitesField = document.createElement('div');
    sitesField.className = 'events-finder__field';
    const sitesLabel = document.createElement('p');
    sitesLabel.className = 'events-finder__label';
    sitesLabel.textContent = 'Event sources';
    const sitesBtn = button(
      `Event sources (${siteCount})`,
      'events-finder__view-toggle',
    );
    sitesBtn.addEventListener('click', () => openSitesWindow(trip.id));
    sitesField.append(sitesLabel, sitesBtn);
    filters.append(sitesField);

    const areas = [...new Set(events.map((ev) => eventArea(ev)).filter(Boolean))];
    const areaChecks = createCityChecks({
      idPrefix: 'trip-area',
      classPrefix: 'events-finder',
      cities: areas,
      groupLabel: 'Neighborhoods',
      selected: null,
      onChange: () => paintList(),
    });
    const areaField = document.createElement('div');
    areaField.className = 'events-finder__field';
    const areaLabel = document.createElement('p');
    areaLabel.className = 'events-finder__label';
    areaLabel.textContent = 'Neighborhoods';
    areaField.append(areaLabel, areaChecks.root);
    filters.append(areaField);

    const calendar = createRangeCalendar({
      idPrefix: 'trip-cal',
      classPrefix: 'events-cal',
      windowFrom: trip.startDate,
      windowTo: trip.endDate,
      onChange: () => paintList(),
    });
    const datesField = document.createElement('div');
    datesField.className = 'events-finder__field';
    const datesLabel = document.createElement('p');
    datesLabel.className = 'events-finder__label';
    datesLabel.textContent = 'Dates';
    datesField.append(datesLabel, calendar.root);
    filters.append(datesField);

    const time = document.createElement('input');
    time.type = 'time';
    time.className = 'events-finder__input events-finder__input--time';
    time.setAttribute('aria-label', 'Earliest');
    time.addEventListener('change', () => paintList());
    const timeField = document.createElement('div');
    timeField.className = 'events-finder__field';
    const timeLabel = document.createElement('p');
    timeLabel.className = 'events-finder__label';
    timeLabel.textContent = 'Earliest (optional)';
    timeField.append(timeLabel, time);
    filters.append(timeField);

    const drawn = Array.isArray(trip.polygons) ? trip.polygons.length : 0;
    const mapField = document.createElement('div');
    mapField.className = 'events-finder__field';
    const mapLabel = document.createElement('p');
    mapLabel.className = 'events-finder__label';
    mapLabel.textContent = 'Areas';
    const mapRow = document.createElement('div');
    mapRow.className = 'trip-panel__row';
    const areaBtn = button(
      drawn ? 'Edit areas' : 'Confirm location',
      'events-finder__view-toggle trip-panel__primary',
    );
    areaBtn.addEventListener('click', () => openMap(trip));
    const mapNote = document.createElement('span');
    mapNote.className = 'trip-panel__note';
    mapNote.textContent = drawn
      ? `${drawn} area${drawn === 1 ? '' : 's'} on the map`
      : 'Draw the neighborhoods you might actually go to.';
    mapRow.append(areaBtn, mapNote);
    mapField.append(mapLabel, mapRow);
    filters.append(mapField);

    const filterActions = document.createElement('div');
    filterActions.className = 'events-finder__filter-actions';
    const showSkippedBtn = document.createElement('button');
    showSkippedBtn.type = 'button';
    showSkippedBtn.className = 'events-finder__show-skipped';
    showSkippedBtn.title = 'Recover events you accidentally skipped';
    showSkippedBtn.setAttribute('aria-pressed', 'false');
    filterActions.append(showSkippedBtn);
    filters.append(filterActions);

    const list = document.createElement('div');
    list.className = 'events-finder__list trip-panel__list';
    browser.append(list);

    const count = document.createElement('p');
    count.className = 'trip-panel__count';
    browser.append(count);

    /** @type {object[]} */
    let skipped = Array.isArray(trip.skippedEvents) ? trip.skippedEvents.slice() : [];
    let showSkipped = false;

    function rememberSkipped(next) {
      skipped = next;
      trip.skippedEvents = next;
      const row = payload?.trips?.find((t) => t.id === trip.id);
      if (row) row.skippedEvents = next;
    }

    function syncShowSkipped() {
      const n = skipped.length;
      showSkippedBtn.textContent = showSkipped
        ? `Hide skipped${n ? ` (${n})` : ''}`
        : `Show skipped${n ? ` (${n})` : ''}`;
      showSkippedBtn.setAttribute('aria-pressed', showSkipped ? 'true' : 'false');
      showSkippedBtn.classList.toggle('events-finder__show-skipped--on', showSkipped);
    }

    showSkippedBtn.addEventListener('click', () => {
      showSkipped = !showSkipped;
      syncShowSkipped();
      paintList();
    });
    syncShowSkipped();

    /**
     * @param {object} ev
     */
    async function skipEvent(ev) {
      const id = String(ev?.id || '').trim();
      if (!id) return;
      const record = {
        id,
        url: String(ev.url || '').trim() || null,
        title: String(ev.title || '').trim() || null,
        start: ev.start != null ? String(ev.start) : null,
        source: ev.source != null ? String(ev.source) : null,
        venue: String(ev.venue || ev.location || '').trim() || null,
        seriesKey: ev.seriesKey != null ? String(ev.seriesKey) : null,
        skippedAt: new Date().toISOString(),
        event: ev,
      };
      rememberSkipped([record, ...skipped.filter((row) => String(row?.id || '') !== id)]);
      syncShowSkipped();
      paintList();
      try {
        await send(`/api/trips/${encodeURIComponent(trip.id)}/skip`, {
          method: 'POST',
          body: JSON.stringify({ event: ev }),
        });
      } catch {
        void load(true);
      }
    }

    /**
     * @param {object} ev
     */
    async function unskipEvent(ev) {
      const id = String(ev?.id || '').trim();
      if (!id) return;
      rememberSkipped(skipped.filter((row) => String(row?.id || '') !== id));
      syncShowSkipped();
      paintList();
      try {
        await send(`/api/trips/${encodeURIComponent(trip.id)}/unskip`, {
          method: 'POST',
          body: JSON.stringify({ id }),
        });
      } catch {
        void load(true);
      }
    }

    function paintList() {
      const selectedAreas = new Set(areaChecks.getSelected().map((c) => c.toLowerCase()));
      const allAreas = selectedAreas.size === 0 || selectedAreas.size === areas.length;
      const days = new Set(calendar.getRange().dates);
      const earliest = normalizeLocalTime(time.value);
      const earliestMins = earliest
        ? Number(earliest.slice(0, 2)) * 60 + Number(earliest.slice(3, 5))
        : null;
      const pool = showSkipped
        ? skipped.map((row) => (row?.event && typeof row.event === 'object' ? row.event : row))
        : events.filter((ev) => !eventMatchesSkip(ev, skipped));
      const shown = pool.filter((ev) => {
        if (ev?.online || ev?.isOnline) return false;
        const area = eventArea(ev);
        if (!allAreas && area && !selectedAreas.has(area.toLowerCase())) return false;
        if (days.size) {
          const start = String(ev.start || '').slice(0, 10);
          const end = String(ev.end || ev.start || '').slice(0, 10);
          if (ev?.airbnb || (ev?.pinned && end > start)) {
            const overlaps = [...days].some((day) => day >= start && day <= end);
            if (!overlaps) return false;
          } else {
            if (!days.has(start)) return false;
          }
        }
        if (earliestMins != null) {
          const mins = startMinutes(ev);
          if (mins != null && mins < earliestMins) return false;
        }
        return true;
      });
      list.replaceChildren();
      if (!shown.length) {
        const none = document.createElement('p');
        none.className = 'trip-panel__empty';
        none.textContent = showSkipped
          ? 'No skipped events.'
          : events.length
            ? 'No events match these filters.'
            : 'No events in the drawn areas for these dates.';
        list.append(none);
      }
      for (const ev of shown) {
        list.append(renderEventCard(ev, {
          skipped: showSkipped,
          onSkip: () => { void skipEvent(ev); },
          onUnskip: () => { void unskipEvent(ev); },
        }));
      }
      count.textContent = showSkipped
        ? `${shown.length} skipped`
        : `${shown.length} event${shown.length === 1 ? '' : 's'}`;
    }

    paintList();
    return browser;
  }

  /**
   * @param {object} ev
   */
  /**
   * Neighborhood inside the trip city. The stored city is usually just "San Juan".
   * @param {object} ev
   */
  function eventArea(ev) {
    if (ev?.airbnb) return '';
    const fold = (value) =>
      String(value || '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '');
    const blob = fold(`${ev?.venue || ''} ${ev?.location || ''} ${ev?.title || ''}`);
    const named = [
      [/viejo san juan|old san juan|san sebastian|tetuan|fortaleza|plaza colon|catedral|tapia y rivera|bastion de las palmas/, 'Old San Juan'],
      [/puerta de tierra|munoz rivera/, 'Puerta de Tierra'],
      [/escambron/, 'Escambrón'],
      [/isla verde/, 'Isla Verde'],
      [/ocean park/, 'Ocean Park'],
      [/condado/, 'Condado'],
      [/santurce/, 'Santurce'],
      [/miramar/, 'Miramar'],
      [/rio piedras/, 'Río Piedras'],
      [/hato rey/, 'Hato Rey'],
      [/toa baja/, 'Toa Baja'],
    ];
    for (const [pattern, name] of named) {
      if (pattern.test(blob)) return name;
    }
    const lat = Number(ev?.lat);
    const lon = Number(ev?.lon);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      if (lat >= 18.46 && lat <= 18.475 && lon <= -66.105 && lon >= -66.13) return 'Old San Juan';
      if (lat >= 18.465 && lat <= 18.472 && lon > -66.098 && lon <= -66.082) return 'Escambrón';
      if (lat >= 18.458 && lat <= 18.47 && lon > -66.108 && lon <= -66.088) return 'Puerta de Tierra';
      if (lat >= 18.448 && lat <= 18.465 && lon > -66.088 && lon <= -66.068) return 'Condado';
      if (lat >= 18.448 && lat <= 18.462 && lon > -66.068 && lon <= -66.052) return 'Ocean Park';
      if (lat >= 18.438 && lat <= 18.462 && lon > -66.052 && lon <= -66.01) return 'Isla Verde';
      if (lat < 18.43 && lat >= 18.39 && lon >= -66.08 && lon <= -66.02) return 'Río Piedras';
    }
    return decodeText(ev?.city || '') || 'Nearby';
  }

  /**
   * @param {string} value
   */
  function decodeText(value) {
    return String(value || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * @param {string} src
   */
  function rewriteEventImageSrc(src) {
    const raw = String(src || '').trim();
    if (!raw) return '';
    try {
      const u = new URL(raw);
      if (u.hostname === 'firebasestorage.googleapis.com' && /getpartiful\.appspot\.com/i.test(u.pathname)) {
        const m = u.pathname.match(/\/o\/(.+)$/);
        if (m) {
          const objectPath = decodeURIComponent(m[1]).replace(/^\/+/, '');
          if (objectPath) return `https://partiful.imgix.net/${objectPath}?fit=clip&w=640&auto=format`;
        }
      }
    } catch {
      /* keep the original */
    }
    return raw;
  }

  /**
   * @param {string} title
   */
  function skipTitleKey(title) {
    return String(title || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Same match as Home: id, series, url, or title plus day.
   * @param {object} event
   * @param {object[]} skipped
   */
  function eventMatchesSkip(event, skipped) {
    const list = Array.isArray(skipped) ? skipped : [];
    if (!event || !list.length) return false;
    const id = String(event.id || '').trim();
    const url = String(event.url || '').trim().toLowerCase();
    const title = String(event.title || '').trim().toLowerCase();
    const day = event.start != null ? String(event.start).slice(0, 10) : '';
    const seriesKey = String(event.seriesKey || '').trim();
    const source = String(event.source || '').trim().toLowerCase();
    const fuzzy = skipTitleKey(event.title);
    const fuzzyKey = fuzzy.length >= 24 && source ? `${source}|${fuzzy}` : '';
    for (const row of list) {
      if (id && String(row?.id || '') === id) return true;
      const rowSeries = String(row?.seriesKey || '').trim();
      if (seriesKey && rowSeries && seriesKey === rowSeries) return true;
      const rowUrl = String(row?.url || '').trim().toLowerCase();
      if (url && rowUrl && (url === rowUrl || url.includes(rowUrl) || rowUrl.includes(url))) return true;
      const rowTitle = String(row?.title || '').trim().toLowerCase();
      const rowDay = row?.start != null ? String(row.start).slice(0, 10) : '';
      if (title && rowTitle && title === rowTitle && day && rowDay && day === rowDay) return true;
      if (fuzzyKey) {
        const rowSource = String(row?.source || '').trim().toLowerCase();
        const rowFuzzy = skipTitleKey(row?.title);
        if (rowSource && rowFuzzy.length >= 24 && `${rowSource}|${rowFuzzy}` === fuzzyKey) return true;
      }
    }
    return false;
  }

  /**
   * @param {string} text
   */
  function sentenceParts(text) {
    return String(text || '')
      .replace(/\s+/g, ' ')
      .trim()
      .split(/(?<=[.!?])\s+/)
      .map((part) => part.trim())
      .filter((part) => part.length > 12);
  }

  /**
   * @param {string} text
   */
  function looksSpanish(text) {
    const spanish = (String(text).match(/\b(el|la|los|las|una|del|para|con|que|por)\b/gi) || []).length;
    const english = (String(text).match(/\b(the|and|with|for|from|this|your|are|is)\b/gi) || []).length;
    return spanish >= 3 && spanish > english;
  }

  /**
   * @param {object} ev
   */
  function cardBlurb(ev) {
    const stored = decodeText(ev?.blurb || '');
    const storedParts = sentenceParts(stored);
    if (storedParts.length >= 2 && !looksSpanish(stored)) {
      return `${storedParts[0]} ${storedParts[1]}`;
    }
    const desc = decodeText(ev?.description || '');
    const descParts = sentenceParts(desc);
    if (descParts.length >= 2 && !looksSpanish(desc)) {
      return `${descParts[0]} ${descParts[1]}`;
    }
    const title = decodeText(ev?.title) || 'This event';
    const place = decodeText(ev?.venue || ev?.location || '');
    const city = decodeText(ev?.city || '');
    const when = tripWhen(ev);
    const price = decodeText(ev?.priceLabel || '');
    const first = place ? `${title} is at ${place}.` : `${title} is in ${city || 'this city'}.`;
    let second = 'See the event page for the time and how to get in.';
    if (price && when && when !== 'Date to be confirmed') second = `${when}. Listed at ${price}.`;
    else if (when && when !== 'Date to be confirmed') second = when.endsWith('.') ? when : `${when}.`;
    else if (price) second = `It is listed at ${price}.`;
    return `${first} ${second}`;
  }

  /**
   * @param {object} ev
   * @param {{ skipped?: boolean, onSkip?: () => void, onUnskip?: () => void }} [opts]
   */
  function renderEventCard(ev, opts = {}) {
    const card = document.createElement('article');
    card.className = 'events-finder__card';
    const eventUrl = String(ev.url || '').trim();
    if (eventUrl) card.title = 'Click to open';

    const snap = document.createElement('div');
    snap.className = 'events-finder__card-snap';
    const imageUrl = rewriteEventImageSrc(ev.imageUrl || ev.raw?.imageUrl || '');
    if (imageUrl) {
      const img = document.createElement('img');
      img.src = imageUrl;
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => {
        snap.replaceChildren();
        snap.classList.add('events-finder__card-snap--empty');
        const placeholder = document.createElement('span');
        placeholder.className = 'events-finder__card-snap-label';
        placeholder.textContent = String(ev.source || 'event').slice(0, 1).toUpperCase();
        snap.append(placeholder);
      });
      snap.append(img);
    } else {
      snap.classList.add('events-finder__card-snap--empty');
      const placeholder = document.createElement('span');
      placeholder.className = 'events-finder__card-snap-label';
      placeholder.textContent = String(ev.source || 'event').slice(0, 1).toUpperCase();
      snap.append(placeholder);
    }

    const head = document.createElement('div');
    head.className = 'events-finder__card-head';
    const title = document.createElement('div');
    title.className = 'events-finder__card-title';
    title.textContent = decodeText(ev.title) || 'Event';
    head.append(title);

    const placeEl = document.createElement('p');
    placeEl.className = 'events-finder__card-place';
    const place = decodeText(ev.venue || ev.location || '');
    if (place) placeEl.textContent = place;
    else placeEl.hidden = true;

    const cityEl = document.createElement('p');
    cityEl.className = 'events-finder__card-city';
    const area = eventArea(ev);
    const placeFold = place.toLowerCase();
    if (area && area.toLowerCase() !== placeFold) cityEl.textContent = area;
    else cityEl.hidden = true;

    const meta = document.createElement('p');
    meta.className = 'events-finder__card-meta';
    meta.textContent = tripWhen(ev);

    const priceEl = document.createElement('p');
    priceEl.className = 'events-finder__card-price';
    const price = decodeText(ev.priceLabel || '');
    if (price) priceEl.textContent = price;
    else priceEl.hidden = true;

    const blurb = document.createElement('p');
    blurb.className = 'events-finder__card-blurb';
    blurb.textContent = cardBlurb(ev);

    const actions = document.createElement('div');
    actions.className = 'events-finder__card-actions';
    const hideBtn = document.createElement('button');
    hideBtn.type = 'button';
    if (opts.skipped) {
      hideBtn.className = 'events-finder__card-action events-finder__card-action--unskip';
      hideBtn.setAttribute('aria-label', 'Restore this event');
      hideBtn.title = 'Unskip — show in the list again';
      hideBtn.textContent = 'Unskip';
      hideBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        opts.onUnskip?.();
      });
    } else {
      hideBtn.className = 'events-finder__card-action events-finder__card-action--hide';
      hideBtn.setAttribute('aria-label', 'Skip this event');
      hideBtn.title = ev.seriesKey
        ? 'Not interested — skip this and future dates at this venue'
        : 'Not interested — skip this event';
      hideBtn.textContent = 'Skip';
      hideBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        opts.onSkip?.();
      });
    }
    actions.append(hideBtn);

    const footer = document.createElement('p');
    footer.className = 'events-finder__card-footer';
    const source = decodeText(ev.source || '');
    if (source) footer.textContent = source;
    else footer.hidden = true;

    if (opts.skipped) card.classList.add('events-finder__card--skipped');
    card.append(snap, head, placeEl, cityEl, meta, priceEl, blurb, actions, footer);
    if (eventUrl) {
      card.addEventListener('click', () => {
        window.open(eventUrl, '_blank', 'noopener');
      });
    }
    return card;
  }

  /**
   * @param {object} trip
   */
  function renderEnded(trip) {
    const box = document.createElement('div');
    box.className = 'trip-panel__ended';
    const title = document.createElement('p');
    title.className = 'trip-panel__title';
    title.textContent = trip.place;
    const when = document.createElement('p');
    when.className = 'trip-panel__when';
    when.textContent = `${formatRange(trip.startDate, trip.endDate)} · events cleared`;
    box.append(title, when);
    if (Array.isArray(trip.platforms) && trip.platforms.length) box.append(renderPlatforms(trip.platforms));
    else {
      const none = document.createElement('p');
      none.className = 'trip-panel__note';
      none.textContent = 'No event sites were saved for this trip.';
      box.append(none);
    }
    return box;
  }

  /**
   * @param {object} trip
   */
  function openMap(trip) {
    const backdrop = document.createElement('div');
    backdrop.className = 'events-finder__map-backdrop trip-panel__map-backdrop';
    const shell = document.createElement('div');
    shell.className = 'events-finder__map-window';
    shell.setAttribute('role', 'dialog');
    shell.setAttribute('aria-modal', 'true');
    shell.setAttribute('aria-label', 'Where you will go');

    const bar = document.createElement('div');
    bar.className = 'events-finder__map-window-bar';
    const title = document.createElement('h2');
    title.className = 'events-finder__map-window-title';
    title.textContent = trip.place || 'Where you will go';
    const close = button('Close', 'events-finder__map-window-close');
    bar.append(title, close);

    const help = document.createElement('p');
    help.className = 'trip-panel__map-help';
    help.textContent = 'Drag to move the map. Two fingers on the trackpad zoom, and so do + and −. The pen draws an area.';

    const findRow = document.createElement('form');
    findRow.className = 'trip-panel__find';
    const findInput = document.createElement('input');
    findInput.className = 'events-finder__input';
    findInput.value = trip.place || '';
    findInput.setAttribute('aria-label', 'Find a place');
    const findBtn = button('Find', 'events-finder__view-toggle');
    findBtn.type = 'submit';
    findRow.append(findInput, findBtn);

    const mapWrap = document.createElement('div');
    mapWrap.className = 'trip-panel__map-wrap';
    const mapEl = document.createElement('div');
    mapEl.className = 'events-finder__map';

    const penBtn = document.createElement('button');
    penBtn.type = 'button';
    penBtn.className = 'trip-panel__pen';
    penBtn.setAttribute('aria-pressed', 'false');
    penBtn.setAttribute('aria-label', 'Draw on the map');
    penBtn.title = 'Draw on the map';
    penBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>';
    mapWrap.append(mapEl, penBtn);

    const actions = document.createElement('div');
    actions.className = 'trip-panel__map-actions';
    const undo = button('Undo point', 'events-finder__view-toggle');
    const closeArea = button('Close area', 'events-finder__view-toggle');
    const deleteArea = button('Delete last area', 'events-finder__view-toggle');
    const save = button('Save areas', 'events-finder__view-toggle trip-panel__primary');
    actions.append(undo, closeArea, deleteArea, save);

    const mapMsg = document.createElement('p');
    mapMsg.className = 'trip-panel__map-msg';
    mapMsg.hidden = true;

    shell.append(bar, help, findRow, mapWrap, mapMsg, actions);
    backdrop.append(shell);
    document.body.append(backdrop);

    /** @type {Array<Array<[number, number]>>} */
    let areas = (trip.polygons || []).map((poly) =>
      (poly.ring || []).map((pt) => /** @type {[number, number]} */ ([Number(pt[0]), Number(pt[1])])),
    );
    /** @type {Array<[number, number]>} */
    let draft = [];
    /** @type {any[]} */
    let layers = [];
    /** @type {any} */
    let map = null;
    /** @type {any} */
    let leaflet = null;
    let penOn = false;
    let stroking = false;
    /** @type {Array<[number, number]>} */
    let stroke = [];
    /** @type {Array<[number, number]>} */
    let preview = [];

    function say(text) {
      mapMsg.hidden = !text;
      mapMsg.textContent = text || '';
    }

    function redraw(L) {
      for (const layer of layers) layer.remove();
      layers = [];
      for (const ring of areas) {
        layers.push(
          L.polygon(ring, {
            color: '#a855f7',
            weight: 2.5,
            fillColor: '#a855f7',
            fillOpacity: 0.26,
          }).addTo(map),
        );
      }
      if (draft.length) {
        layers.push(L.polyline(draft, { color: '#c084fc', weight: 2.5 }).addTo(map));
        for (const pt of draft) {
          layers.push(
            L.circleMarker(pt, {
              radius: 4,
              color: '#c084fc',
              fillColor: '#c084fc',
              fillOpacity: 1,
              weight: 1,
            }).addTo(map),
          );
        }
      }
      if (preview.length) {
        layers.push(L.polyline(preview, { color: '#c084fc', weight: 3 }).addTo(map));
      }
    }

    function destroy() {
      document.removeEventListener('keydown', onKey);
      if (map) map.remove();
      backdrop.remove();
    }

    /**
     * @param {KeyboardEvent} e
     */
    function onKey(e) {
      if (e.key === 'Escape') destroy();
    }
    document.addEventListener('keydown', onKey);
    close.addEventListener('click', destroy);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) destroy();
    });

    undo.addEventListener('click', () => {
      draft.pop();
      say('');
      if (map) void loadLeaflet().then((L) => redraw(L));
    });
    closeArea.addEventListener('click', () => {
      if (draft.length < 3) {
        say('An area needs at least three corners.');
        return;
      }
      areas.push(draft);
      draft = [];
      say(`${areas.length} area${areas.length === 1 ? '' : 's'} ready.`);
      void loadLeaflet().then((L) => redraw(L));
    });
    deleteArea.addEventListener('click', () => {
      areas.pop();
      say('');
      void loadLeaflet().then((L) => redraw(L));
    });

    findRow.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = findInput.value.trim();
      if (!q) return;
      void (async () => {
        findBtn.disabled = true;
        try {
          if (areas.length > 0 || trip.lat != null) {
            // Non-destructive pan: move map to the searched town (e.g. Cabo Rojo) while
            // keeping existing polygons and trip name intact so you can add another area.
            const res = await fetch(`/api/trips/geocode?q=${encodeURIComponent(q)}`, { cache: 'no-store' });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data?.ok || !data?.geo) {
              throw new Error(data?.error || 'Could not find that place.');
            }
            if (map) map.setView([data.geo.lat, data.geo.lon], 12);
            say(`Moved map to ${data.geo.label || q}. Use the pen to circle an area, then Save areas.`);
          } else {
            const data = await send(`/api/trips/${trip.id}/place`, {
              method: 'POST',
              body: JSON.stringify({ place: q }),
            });
            if (data.trip?.lat != null && map) {
              map.setView([data.trip.lat, data.trip.lon], 12);
              title.textContent = data.trip.place;
              if (!data.trip.polygons?.length) {
                areas = [];
                draft = [];
                void loadLeaflet().then((L) => redraw(L));
              }
            }
            say('');
            await load(true);
          }
        } catch (err) {
          say(err?.message || 'Could not find that place.');
        } finally {
          findBtn.disabled = false;
        }
      })();
    });

    save.addEventListener('click', () => {
      void (async () => {
        if (draft.length >= 3) {
          areas.push(draft);
          draft = [];
        }
        if (!areas.length) {
          say('Draw at least one area, then close it.');
          return;
        }
        save.disabled = true;
        try {
          await send(`/api/trips/${trip.id}/areas`, {
            method: 'PUT',
            body: JSON.stringify({
              polygons: areas.map((ring) => ({ ring })),
            }),
          });
          destroy();
          await startSearch(trip.id, save);
        } catch (err) {
          say(err?.message || 'Could not save those areas.');
          save.disabled = false;
        }
      })();
    });

    /**
     * Drag pans. The + and − buttons zoom. A mouse-wheel notch does not.
     * Two fingers on the trackpad do: a pinch, or a two-finger scroll.
     * The pen turns movement into a drawing and turns panning off.
     * @param {boolean} on
     */
    function setPen(on) {
      penOn = on;
      penBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      penBtn.classList.toggle('trip-panel__pen--on', on);
      mapEl.classList.toggle('trip-panel__map--draw', on);
      if (!map) return;
      if (on) {
        map.dragging.disable();
        map.touchZoom.disable();
        map.boxZoom.disable();
        map.keyboard.disable();
        if (map.tap && map.tap.disable) map.tap.disable();
      } else {
        if (stroking) {
          stroking = false;
          stroke = [];
          preview = [];
        }
        map.dragging.enable();
        map.touchZoom.enable();
        map.boxZoom.enable();
        map.keyboard.enable();
        if (map.tap && map.tap.enable) map.tap.enable();
      }
      if (map.scrollWheelZoom) map.scrollWheelZoom.disable();
    }

    /**
     * @param {PointerEvent} e
     */
    function latLngFromPointer(e) {
      if (!map || !leaflet) return null;
      const point = map.mouseEventToContainerPoint(e);
      const ll = map.containerPointToLatLng(point);
      return /** @type {[number, number]} */ ([ll.lat, ll.lng]);
    }

    penBtn.addEventListener('click', () => {
      setPen(!penOn);
      say(penOn ? 'Drag an outline, or click corners and then close the area.' : '');
    });

    mapEl.addEventListener('pointerdown', (e) => {
      if (!penOn || !map || e.button !== 0) return;
      const target = /** @type {Element} */ (e.target);
      if (target.closest && target.closest('.leaflet-control, .trip-panel__pen')) return;
      e.preventDefault();
      stroking = true;
      stroke = [];
      const pt = latLngFromPointer(e);
      if (pt) stroke.push(pt);
      try {
        mapEl.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    });

    mapEl.addEventListener('pointermove', (e) => {
      if (!stroking || !penOn) return;
      const pt = latLngFromPointer(e);
      if (!pt) return;
      const last = stroke[stroke.length - 1];
      if (last && map) {
        const a = map.latLngToContainerPoint(last);
        const b = map.latLngToContainerPoint(pt);
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        if (dx * dx + dy * dy < 64) return;
      }
      stroke.push(pt);
      preview = stroke.slice();
      if (leaflet) redraw(leaflet);
    });

    mapEl.addEventListener('pointerup', (e) => {
      if (!stroking) return;
      stroking = false;
      try {
        mapEl.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      if (stroke.length >= 3) {
        areas.push(stroke);
        stroke = [];
        preview = [];
        say(`${areas.length} area${areas.length === 1 ? '' : 's'} ready.`);
      } else if (stroke.length >= 1) {
        draft.push(stroke[0]);
        stroke = [];
        preview = [];
        say('Click more corners, then close the area.');
      }
      if (leaflet) redraw(leaflet);
    });

    mapEl.addEventListener('pointercancel', () => {
      stroking = false;
      stroke = [];
    });

    // Pinch is a wheel event with ctrl held. Two-finger scroll is small pixel deltas.
    // A mouse notch is a line delta, or about 100–120 pixels, and does not zoom.
    // The gesture scales the existing tiles with the fingers, then settles once.
    const pxPerZoom = 220;
    /** @type {{ startZoom: number, pixels: number, origin: any, center: any, zoom: number, moved: boolean } | null} */
    let trackpadGesture = null;
    let trackpadGestureTimer = 0;

    function finishTrackpadZoom() {
      const gesture = trackpadGesture;
      trackpadGesture = null;
      if (!map || !gesture || !gesture.moved) return;
      map._resetView(gesture.center, map._limitZoom(gesture.zoom));
    }

    mapEl.addEventListener(
      'wheel',
      (e) => {
        const pinch = e.ctrlKey;
        const dy = e.deltaY;
        const fineScroll =
          e.deltaMode === 0 && Math.abs(dy) > 0 && Math.abs(dy) < 100 && Math.abs(dy) >= Math.abs(e.deltaX);
        if (!pinch && !fineScroll) return;
        e.preventDefault();
        if (!map || penOn) return;
        let pixels = dy;
        if (e.deltaMode === 1) pixels *= 16;
        else if (e.deltaMode === 2) pixels *= 120;

        if (map._animatingZoom) {
          map._animatingZoom = false;
          if (map._mapPane) map._mapPane.classList.remove('leaflet-zoom-anim');
          if (map._animateToCenter) {
            map._resetView(map._animateToCenter, map._limitZoom(map._animateToZoom));
          }
        }

        if (!trackpadGesture) {
          const cursor = map.mouseEventToContainerPoint(e);
          trackpadGesture = {
            startZoom: map.getZoom(),
            pixels: 0,
            origin: map.containerPointToLatLng(cursor),
            center: map.getCenter(),
            zoom: map.getZoom(),
            moved: false,
          };
          map._stop();
        }
        const gesture = trackpadGesture;
        gesture.pixels += pixels;
        let zoom = gesture.startZoom - gesture.pixels / pxPerZoom;
        const min = map.getMinZoom();
        const max = map.getMaxZoom();
        if (zoom < min) zoom = min;
        if (zoom > max) zoom = max;
        const cursor = map.mouseEventToContainerPoint(e);
        const delta = cursor.subtract(map.getSize().divideBy(2));
        gesture.zoom = zoom;
        gesture.center = map.unproject(map.project(gesture.origin, zoom).subtract(delta), zoom);
        if (!gesture.moved) {
          map._moveStart(true, false);
          gesture.moved = true;
        }
        map._move(gesture.center, gesture.zoom, { pinch: true, round: false });
        window.clearTimeout(trackpadGestureTimer);
        trackpadGestureTimer = window.setTimeout(finishTrackpadZoom, 140);
      },
      { passive: false },
    );

    void loadLeaflet()
      .then((L) => {
        leaflet = L;
        map = L.map(mapEl, {
          zoomControl: true,
          attributionControl: true,
          dragging: true,
          // Stop with the pointer. Coasting makes it hard to line up a neighborhood.
          inertia: false,
          zoomSnap: 0,
          zoomDelta: 1,
          scrollWheelZoom: false,
          doubleClickZoom: false,
          touchZoom: true,
          boxZoom: true,
          fadeAnimation: false,
        });
        L.tileLayer(
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
          {
            maxZoom: 19,
            minZoom: 3,
            attribution: 'Tiles © Esri',
            updateWhenZooming: false,
            keepBuffer: 4,
          },
        ).addTo(map);
        if (map.scrollWheelZoom) map.scrollWheelZoom.disable();
        const lat = Number(trip.lat);
        const lon = Number(trip.lon);
        if (Number.isFinite(lat) && Number.isFinite(lon)) map.setView([lat, lon], 12);
        else map.setView([20, 0], 2);
        redraw(L);
        setTimeout(() => map.invalidateSize(), 200);
      })
      .catch(() => say('The map could not load.'));
  }

  body.addEventListener('focusout', () => {
    if (!paintPending) return;
    setTimeout(() => {
      if (paintPending) paint();
    }, 0);
  });

  document.addEventListener('dashbird-trip-ask-ready', () => {
    if (payload) paint(true);
  });

  void load().catch((e) => setStatus(e?.message || 'Could not load trips.', true));
}
