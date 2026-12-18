/**
 * Dashboard chrome on the standalone Library page: place label and the desktop/phone toggle.
 * The phone shell loads this page in an iframe; that embed hides the header, so skip the work.
 */
import { mountViewModeToggle } from '/js/panels/view-mode-toggle.js';
import { startDeviceLocation, subscribeDevicePlace } from '/js/lib/device-location.js';

if (!document.documentElement.classList.contains('is-embed')) {
  mountViewModeToggle(document.getElementById('mount-view-mode'));

  const placeEl = document.getElementById('mount-topbar-context');

  /**
   * @param {{ shortLabel?: string, source?: string, label?: string } | null | undefined} place
   */
  function renderPlace(place) {
    if (!placeEl || !place) return;
    const loc = (place.shortLabel || '').trim() || '—';
    const live = place.source === 'device';
    placeEl.replaceChildren();
    const line = document.createElement('span');
    line.className = 'topbar__context-line topbar__context-loc';
    line.textContent = live ? `${loc} · live` : loc;
    placeEl.append(line);
    placeEl.title = live
      ? `Your current location (${place.label || loc}).`
      : 'Server default location. Allow location in the browser for live updates.';
  }

  fetch('/api/config')
    .then((r) => (r.ok ? r.json() : {}))
    .then((config) => {
      startDeviceLocation(config).then((place) => {
        if (place) renderPlace(place);
      });
      subscribeDevicePlace(renderPlace);
    })
    .catch(() => {});
}
