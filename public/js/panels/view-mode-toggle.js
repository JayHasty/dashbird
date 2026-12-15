import { readViewMode, writeViewMode } from '../lib/view-mode.js';

/**
 * One topbar icon for the other layout. Mobile shows the desktop icon;
 * desktop shows the phone icon. Changing mode reloads so the other boot
 * path never downloads unused panel chunks.
 * @param {HTMLElement | null} root
 */
export function mountViewModeToggle(root) {
  if (!root) return;
  root.replaceChildren();
  root.classList.add('view-mode-toggle');

  const current = readViewMode();
  const next = current === 'mobile' ? 'desktop' : 'mobile';
  const label = next === 'desktop' ? 'View desktop' : 'View mobile';

  const phoneSvg =
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">' +
    '<path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" ' +
    'd="M8 2.75h8a1.75 1.75 0 0 1 1.75 1.75v15a1.75 1.75 0 0 1-1.75 1.75H8A1.75 1.75 0 0 1 6.25 19.5v-15A1.75 1.75 0 0 1 8 2.75z"/>' +
    '<path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" d="M10.5 18.25h3"/>' +
    '</svg>';

  const desktopSvg =
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">' +
    '<path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" ' +
    'd="M4.5 5.5h15A1.5 1.5 0 0 1 21 7v8.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 15.5V7a1.5 1.5 0 0 1 1.5-1.5z"/>' +
    '<path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" d="M8 20.5h8M12 17v3.5"/>' +
    '</svg>';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'view-mode-toggle__btn';
  btn.setAttribute('aria-label', label);
  btn.title = label;
  btn.innerHTML = next === 'desktop' ? desktopSvg : phoneSvg;
  btn.addEventListener('click', () => {
    writeViewMode(next);
    location.reload();
  });
  root.append(btn);
}
