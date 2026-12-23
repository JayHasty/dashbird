import {
  initMobileHistory,
  pushMobileNav,
  setMobileNavApplyHandler,
  runMobileNavApply,
  isMobileNavApplying,
} from '../lib/mobile-history.js';

const MOBILE_TAB_KEY = 'dashbirdMobileTab';
/** Bump when any mobile panel module changes (cache-bust dynamic imports). */
const MOBILE_PANELS_V = 'trip-event-times-20261221';
function phoneDeviceBindUrl() {
  let did = '';
  try { did = String(localStorage.getItem('dashbird_did') || '').trim(); } catch { /* ignore */ }
  return did ? `/auth/device-bind?did=${encodeURIComponent(did)}` : '/auth/device-bind';
}

/**
 * @param {unknown} err
 * @param {string} moduleUrl
 * @returns {Promise<string>}
 */
async function describeModuleImportError(err, moduleUrl) {
  let detail = err instanceof Error ? err.message : String(err);
  const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : '';
  if (cause && !detail.includes(cause)) detail += ` (${cause})`;
  try {
    const r = await fetch(moduleUrl, { credentials: 'same-origin', cache: 'no-store' });
    if (!r.ok) {
      if (r.status === 401) {
        detail += ` — session expired; open ${phoneDeviceBindUrl()}`;
        return detail;
      }
      detail += ` — server returned HTTP ${r.status}`;
      return detail;
    }
    const ct = String(r.headers.get('content-type') || '').toLowerCase();
    if (ct && !ct.includes('javascript') && !ct.includes('ecmascript')) {
      detail += ` — expected JavaScript, got ${ct.split(';')[0]}`;
    }
  } catch {
    /* ignore probe errors */
  }
  return detail;
}

/**
 * @returns {import('../lib/mobile-history.js').MobileTab}
 */
function loadTab() {
  try {
    const t = localStorage.getItem(MOBILE_TAB_KEY);
    if (t === 'groups') {
      try {
        localStorage.setItem('dashbirdMobileNetworkSection', 'groups');
        localStorage.setItem(MOBILE_TAB_KEY, 'network');
      } catch {
        /* ignore */
      }
      return 'network';
    }
    if (t === 'more') return 'library';
    if (
      t === 'notes' ||
      t === 'network' ||
      t === 'events' ||
      t === 'tasks' ||
      t === 'gmail' ||
      t === 'now' ||
      t === 'library'
    ) {
      return t;
    }
  } catch {
    /* ignore */
  }
  return 'notes';
}

/**
 * @param {import('../lib/mobile-history.js').MobileTab} tab
 */
function saveTab(tab) {
  try {
    localStorage.setItem(MOBILE_TAB_KEY, tab);
  } catch {
    /* ignore */
  }
}

/**
 * @param {string} next
 * @returns {import('../lib/mobile-history.js').MobileTab}
 */
function canonicalTab(next) {
  return next === 'groups' ? 'network' : /** @type {import('../lib/mobile-history.js').MobileTab} */ (next);
}

/**
 * Lean mobile shell: Now | Notes | Mail | Events | Contacts | Library.
 * Tasks opens from the button row under Now. Groups live inside Contacts.
 * @param {{
 *   tabsRoot?: HTMLElement | null,
 *   notesRoot?: HTMLElement | null,
 *   networkRoot?: HTMLElement | null,
 *   eventsRoot?: HTMLElement | null,
 *   groupsRoot?: HTMLElement | null,
 *   tasksRoot?: HTMLElement | null,
 *   gmailRoot?: HTMLElement | null,
 * }} mounts
 */
export function mountMobileShell(mounts = {}) {
  const page = document.getElementById('page-mobile');
  if (page) page.hidden = false;

  const tabsRoot = mounts.tabsRoot || document.getElementById('mount-mobile-tabs');
  const notesRoot = mounts.notesRoot || document.getElementById('mount-mobile-notes');
  const networkRoot = mounts.networkRoot || document.getElementById('mount-mobile-network');
  const eventsRoot = mounts.eventsRoot || document.getElementById('mount-mobile-events');
  const groupsRoot = mounts.groupsRoot || document.getElementById('mount-mobile-groups');
  const tasksRoot = mounts.tasksRoot || document.getElementById('mount-mobile-tasks');
  const gmailRoot = mounts.gmailRoot || document.getElementById('mount-mobile-gmail');
  const nowRoot = mounts.nowRoot || document.getElementById('mount-mobile-now');
  const libraryRoot = mounts.libraryRoot || document.getElementById('mount-mobile-library');
  if (
    !tabsRoot ||
    !notesRoot ||
    !networkRoot ||
    !eventsRoot ||
    !tasksRoot ||
    !gmailRoot ||
    !nowRoot ||
    !libraryRoot
  ) {
    return;
  }

  tabsRoot.replaceChildren();
  tabsRoot.classList.add('mobile-shell__tabs');

  let tab = loadTab();
  let notesMounted = false;
  let networkMounted = false;
  let eventsMounted = false;
  let tasksMounted = false;
  let gmailMounted = false;
  let nowMounted = false;
  let libraryMounted = false;

  const notesBtn = document.createElement('button');
  notesBtn.type = 'button';
  notesBtn.className = 'mobile-shell__tab mobile-shell__tab--notes';
  notesBtn.textContent = 'Notes';

  const gmailBtn = document.createElement('button');
  gmailBtn.type = 'button';
  gmailBtn.className = 'mobile-shell__tab mobile-shell__tab--mail';
  gmailBtn.textContent = 'Mail';

  const eventsBtn = document.createElement('button');
  eventsBtn.type = 'button';
  eventsBtn.className = 'mobile-shell__tab mobile-shell__tab--events';
  eventsBtn.textContent = 'Events';

  const networkBtn = document.createElement('button');
  networkBtn.type = 'button';
  networkBtn.className = 'mobile-shell__tab mobile-shell__tab--contacts';
  networkBtn.textContent = 'Contacts';

  const libraryBtn = document.createElement('button');
  libraryBtn.type = 'button';
  libraryBtn.className = 'mobile-shell__tab mobile-shell__tab--library';
  libraryBtn.textContent = 'Library';

  if (groupsRoot) groupsRoot.hidden = true;

  const nowBtn = document.createElement('button');
  nowBtn.type = 'button';
  nowBtn.className = 'mobile-shell__tab mobile-shell__tab--now';
  nowBtn.textContent = 'Now';

  tabsRoot.append(nowBtn, notesBtn, gmailBtn, eventsBtn, networkBtn, libraryBtn);

  function syncTabs() {
    notesBtn.classList.toggle('mobile-shell__tab--active', tab === 'notes');
    gmailBtn.classList.toggle('mobile-shell__tab--active', tab === 'gmail');
    eventsBtn.classList.toggle('mobile-shell__tab--active', tab === 'events');
    networkBtn.classList.toggle('mobile-shell__tab--active', tab === 'network');
    nowBtn.classList.toggle('mobile-shell__tab--active', tab === 'now');
    libraryBtn.classList.toggle('mobile-shell__tab--active', tab === 'library');
    notesBtn.setAttribute('aria-pressed', tab === 'notes' ? 'true' : 'false');
    gmailBtn.setAttribute('aria-pressed', tab === 'gmail' ? 'true' : 'false');
    eventsBtn.setAttribute('aria-pressed', tab === 'events' ? 'true' : 'false');
    networkBtn.setAttribute('aria-pressed', tab === 'network' ? 'true' : 'false');
    nowBtn.setAttribute('aria-pressed', tab === 'now' ? 'true' : 'false');
    libraryBtn.setAttribute('aria-pressed', tab === 'library' ? 'true' : 'false');
    notesRoot.hidden = tab !== 'notes';
    tasksRoot.hidden = tab !== 'tasks';
    gmailRoot.hidden = tab !== 'gmail';
    eventsRoot.hidden = tab !== 'events';
    networkRoot.hidden = tab !== 'network';
    nowRoot.hidden = tab !== 'now';
    libraryRoot.hidden = tab !== 'library';
  }

  /**
   * @param {HTMLElement} statusEl
   * @param {string} label
   * @param {unknown} err
   * @param {string} [moduleUrl]
   */
  async function showPanelLoadError(statusEl, label, err, moduleUrl) {
    const detail = moduleUrl
      ? await describeModuleImportError(err, moduleUrl)
      : err instanceof Error
        ? err.message
        : String(err);
    statusEl.replaceChildren();
    statusEl.append(`${label} failed: ${detail}`);
    if (detail.includes('session expired') || detail.includes('401')) {
      statusEl.append(document.createElement('br'));
      const a = document.createElement('a');
      a.href = phoneDeviceBindUrl();
      a.textContent = 'Re-trust this phone';
      a.style.color = 'inherit';
      a.style.textDecoration = 'underline';
      statusEl.append(a);
    }
  }

  async function ensureNotes() {
    if (notesMounted) return;
    notesMounted = true;
    notesRoot.replaceChildren();
    const status = document.createElement('p');
    status.className = 'mobile-shell__status';
    status.textContent = 'Loading notes…';
    notesRoot.append(status);
    const notesUrl = new URL(`./keep-notes.js?v=${MOBILE_PANELS_V}`, import.meta.url).href;
    try {
      const { mountKeepNotes } = await import(notesUrl);
      notesRoot.replaceChildren();
      mountKeepNotes(notesRoot);
    } catch (e) {
      await showPanelLoadError(status, 'Notes', e, notesUrl);
      notesMounted = false;
    }
  }

  async function ensureNetwork() {
    if (networkMounted) return;
    networkMounted = true;
    networkRoot.replaceChildren();
    const status = document.createElement('p');
    status.className = 'mobile-shell__status';
    status.textContent = 'Loading contacts…';
    networkRoot.append(status);
    try {
      const { mountNetworkContactsMobile } = await import(
        `./network-contacts-mobile.js?v=${MOBILE_PANELS_V}`
      );
      mountNetworkContactsMobile(networkRoot);
    } catch (e) {
      status.textContent = `Contacts failed: ${e?.message || e}`;
      networkMounted = false;
    }
  }

  async function ensureEvents() {
    if (eventsMounted) return;
    eventsMounted = true;
    eventsRoot.replaceChildren();
    const tabs = document.createElement('div');
    tabs.className = 'events-rail-tabs mobile-events__tabs';
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Events pages');
    const homeTab = document.createElement('button');
    homeTab.type = 'button';
    homeTab.className = 'events-rail-tabs__tab events-rail-tabs__tab--active';
    homeTab.id = 'mobile-events-tab-home';
    homeTab.setAttribute('role', 'tab');
    homeTab.setAttribute('aria-selected', 'true');
    homeTab.setAttribute('aria-controls', 'mobile-events-home');
    homeTab.textContent = 'Home';
    const tripTab = document.createElement('button');
    tripTab.type = 'button';
    tripTab.className = 'events-rail-tabs__tab';
    tripTab.id = 'mobile-events-tab-trip';
    tripTab.setAttribute('role', 'tab');
    tripTab.setAttribute('aria-selected', 'false');
    tripTab.setAttribute('aria-controls', 'mobile-events-trip');
    tripTab.textContent = 'Trip';
    tabs.append(homeTab, tripTab);

    const tripHost = document.createElement('section');
    tripHost.className = 'mobile-events__section-card mobile-events__section-card--trip trip-panel-host';
    tripHost.id = 'mobile-events-trip';
    tripHost.setAttribute('role', 'tabpanel');
    tripHost.setAttribute('aria-labelledby', 'mobile-events-tab-trip');
    tripHost.hidden = true;
    const homeCard = document.createElement('section');
    homeCard.className = 'mobile-events__section-card mobile-events__section-card--home';
    homeCard.id = 'mobile-events-home';
    homeCard.setAttribute('role', 'tabpanel');
    homeCard.setAttribute('aria-labelledby', 'mobile-events-tab-home');
    const eventsHost = document.createElement('div');
    homeCard.append(eventsHost);
    eventsRoot.append(tabs, homeCard, tripHost);

    /** @param {'home' | 'trip'} which */
    function showMobileEventsPage(which) {
      const tripOn = which === 'trip';
      homeCard.hidden = tripOn;
      tripHost.hidden = !tripOn;
      homeTab.classList.toggle('events-rail-tabs__tab--active', !tripOn);
      tripTab.classList.toggle('events-rail-tabs__tab--active', tripOn);
      homeTab.setAttribute('aria-selected', tripOn ? 'false' : 'true');
      tripTab.setAttribute('aria-selected', tripOn ? 'true' : 'false');
    }
    homeTab.addEventListener('click', () => showMobileEventsPage('home'));
    tripTab.addEventListener('click', () => showMobileEventsPage('trip'));
    const eventsModuleUrl = new URL(`./events-finder-mobile.js?v=${MOBILE_PANELS_V}`, import.meta.url).href;
    try {
      const [{ mountEventsFinderMobile }, { mountTripPanel }] = await Promise.all([
        import(eventsModuleUrl),
        import(`./trip-panel.js?v=${MOBILE_PANELS_V}`),
      ]);
      mountTripPanel(tripHost, { showHeading: false });
      mountEventsFinderMobile(eventsHost);
    } catch (e) {
      eventsHost.textContent = `Events failed: ${await describeModuleImportError(e, eventsModuleUrl)}`;
      eventsMounted = false;
    }
  }

  async function ensureTasks() {
    if (tasksMounted) return;
    tasksMounted = true;
    tasksRoot.replaceChildren();
    const status = document.createElement('p');
    status.className = 'mobile-shell__status';
    status.textContent = 'Loading tasks…';
    tasksRoot.append(status);
    try {
      const [{ mountTasksMobile }, config] = await Promise.all([
        import(`./tasks-mobile.js?v=${MOBILE_PANELS_V}`),
        fetch('/api/config', { cache: 'no-store' })
          .then((r) => r.json())
          .catch(() => ({})),
      ]);
      mountTasksMobile(tasksRoot, config && typeof config === 'object' ? config : {});
    } catch (e) {
      status.textContent = `Tasks failed: ${e?.message || e}`;
      tasksMounted = false;
    }
  }

  async function ensureNow() {
    if (nowMounted) return;
    nowMounted = true;
    nowRoot.replaceChildren();
    const status = document.createElement('p');
    status.className = 'mobile-shell__status';
    status.textContent = 'Loading now…';
    nowRoot.append(status);
    try {
      const { mountNow } = await import(`./now.js?v=${MOBILE_PANELS_V}`);
      nowRoot.replaceChildren();
      mountNow(nowRoot, { device: 'phone' });
    } catch (e) {
      status.textContent = `Now failed: ${e?.message || e}`;
      nowMounted = false;
    }
  }

  function ensureLibraryFillStyles() {
    if (document.getElementById('mobile-library-fill-css')) return;
    // Phones restoring a cached shell can import this module while holding an older
    // styles.css, leaving the iframe at the browser default 300x150 white-bordered box.
    const style = document.createElement('style');
    style.id = 'mobile-library-fill-css';
    style.textContent = [
      '#mount-mobile-library{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;overflow:hidden;padding:0;}',
      '#mount-mobile-library[hidden]{display:none!important;}',
      '.mobile-shell__library-switch{flex:0 0 auto;}',
      '.mobile-shell__library-frame{position:relative;flex:1 1 auto;width:100%;min-height:0;}',
      '.mobile-shell__library-frame[hidden]{display:none!important;}',
      '.mobile-shell__library-frame-iframe{position:absolute;inset:0;width:100%;height:100%;border:0;display:block;background:#0a1018;}',
      '.mobile-shell__library-tools{flex:1 1 auto;min-height:0;overflow:auto;}',
    ].join('\n');
    document.head.append(style);
  }

  async function ensureLibrary() {
    if (libraryMounted) return;
    libraryMounted = true;
    ensureLibraryFillStyles();
    libraryRoot.replaceChildren();
    const switcher = document.createElement('div');
    switcher.className = 'mobile-shell__library-switch';
    const videosBtn = document.createElement('button');
    videosBtn.type = 'button';
    videosBtn.className = 'mobile-shell__library-switch-btn mobile-shell__library-switch-btn--on';
    videosBtn.textContent = 'Videos';
    const toolsBtn = document.createElement('button');
    toolsBtn.type = 'button';
    toolsBtn.className = 'mobile-shell__library-switch-btn';
    toolsBtn.textContent = 'Tools';
    switcher.append(videosBtn, toolsBtn);
    const videosWrap = document.createElement('div');
    videosWrap.className = 'mobile-shell__library-frame';
    videosWrap.style.cssText = 'position:relative;flex:1 1 auto;width:100%;min-height:0;';
    const videosPane = document.createElement('iframe');
    videosPane.className = 'mobile-shell__library-frame-iframe';
    videosPane.setAttribute('frameborder', '0');
    videosPane.style.cssText =
      'position:absolute;inset:0;width:100%;height:100%;border:0;display:block;background:#0a1018;';
    videosPane.title = 'Video library';
    videosPane.src = '/library/';
    videosWrap.append(videosPane);
    const toolsPane = document.createElement('div');
    toolsPane.className = 'mobile-shell__library-tools';
    toolsPane.hidden = true;
    libraryRoot.append(switcher, videosWrap, toolsPane);
    let toolsReady = false;
    videosBtn.addEventListener('click', () => {
      videosWrap.hidden = false;
      toolsPane.hidden = true;
      videosBtn.classList.add('mobile-shell__library-switch-btn--on');
      toolsBtn.classList.remove('mobile-shell__library-switch-btn--on');
    });
    toolsBtn.addEventListener('click', async () => {
      videosWrap.hidden = true;
      toolsPane.hidden = false;
      toolsBtn.classList.add('mobile-shell__library-switch-btn--on');
      videosBtn.classList.remove('mobile-shell__library-switch-btn--on');
      if (toolsReady) return;
      toolsReady = true;
      try {
        const { mountToolLibrary } = await import(`./tool-library.js?v=${MOBILE_PANELS_V}`);
        mountToolLibrary(toolsPane);
      } catch (e) {
        toolsReady = false;
        toolsPane.textContent = `Tools failed: ${e?.message || e}`;
      }
    });
  }

  async function ensureGmail() {
    if (gmailMounted) return;
    gmailMounted = true;
    gmailRoot.replaceChildren();
    const status = document.createElement('p');
    status.className = 'mobile-shell__status';
    status.textContent = 'Loading mail…';
    gmailRoot.append(status);
    try {
      const { mountGmailSummaryMobile } = await import(
        `./gmail-summary-mobile.js?v=${MOBILE_PANELS_V}`
      );
      mountGmailSummaryMobile(gmailRoot);
    } catch (e) {
      status.textContent = `Mail failed: ${e?.message || e}`;
      gmailMounted = false;
    }
  }

  /**
   * @param {import('../lib/mobile-history.js').MobileTab} next
   * @param {{ fromHistory?: boolean }} [opts]
   */
  async function setTab(next, opts = {}) {
    tab = canonicalTab(next);
    saveTab(tab);
    syncTabs();
    if (tab === 'notes') {
      await ensureNotes();
      document.dispatchEvent(new CustomEvent('dashbird:mobile-nav', { detail: { tab: 'notes', pane: 'list' } }));
    } else if (tab === 'network') await ensureNetwork();
    else if (tab === 'tasks') {
      await ensureTasks();
      document.dispatchEvent(new CustomEvent('dashbird:mobile-nav', { detail: { tab: 'tasks', pane: 'list' } }));
    } else if (tab === 'gmail') await ensureGmail();
    else if (tab === 'now') await ensureNow();
    else if (tab === 'library') await ensureLibrary();
    else await ensureEvents();
  }

  /**
   * @param {import('../lib/mobile-history.js').MobileTab} next
   */
  function onTabClick(next) {
    if (isMobileNavApplying()) return;
    /** @type {import('../lib/mobile-history.js').MobileNavState} */
    const frame = { dashbirdMobile: true, tab: next, pane: 'list' };
    // Re-tapping Contacts returns to the people list. Coming back from another
    // shell tab keeps the last Contacts section (Groups / More) via history spread.
    if (next === 'network' && next === tab) frame.section = 'contacts';
    if (next === tab) {
      pushMobileNav(frame);
      document.dispatchEvent(new CustomEvent('dashbird:mobile-nav', { detail: frame }));
      return;
    }
    pushMobileNav(frame);
    void setTab(next).then(() => {
      document.dispatchEvent(new CustomEvent('dashbird:mobile-nav', { detail: frame }));
    });
  }

  initMobileHistory(tab);

  setMobileNavApplyHandler((state) =>
    runMobileNavApply(state, async (s) => {
      const next = canonicalTab(s.tab);
      if (next !== tab) await setTab(next, { fromHistory: true });
      document.dispatchEvent(new CustomEvent('dashbird:mobile-nav', { detail: s }));
    }),
  );

  notesBtn.addEventListener('click', () => onTabClick('notes'));
  nowBtn.addEventListener('click', () => onTabClick('now'));
  gmailBtn.addEventListener('click', () => onTabClick('gmail'));
  eventsBtn.addEventListener('click', () => onTabClick('events'));
  networkBtn.addEventListener('click', () => onTabClick('network'));
  libraryBtn.addEventListener('click', () => onTabClick('library'));

  document.addEventListener('dashbird:mobile-goto', (e) => {
    const d = e.detail;
    if (!d?.tab) return;
    const tabName = canonicalTab(d.tab);
    /** @type {'contacts' | 'groups' | undefined} */
    let section = d.section;
    if (d.tab === 'groups') section = section || 'groups';
    if (tabName === 'network' && !section) {
      section = d.pane === 'group' ? 'groups' : 'contacts';
    }
    const frame = {
      dashbirdMobile: true,
      tab: tabName,
      pane: d.pane || 'list',
      section,
      contactId: d.contactId,
      groupId: d.groupId,
      projectId: d.projectId,
    };
    pushMobileNav(/** @type {import('../lib/mobile-history.js').MobileNavState} */ (frame));
    void setTab(tabName).then(() => {
      document.dispatchEvent(new CustomEvent('dashbird:mobile-nav', { detail: frame }));
    });
  });

  void setTab(tab);
}
