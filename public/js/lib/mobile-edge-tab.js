/**
 * Mobile Scratch and Dev controls sit on the right edge as small tabs.
 * Touching a collapsed tab expands it into the larger pill. The expanded pill
 * opens its panel, and the collapse control returns it to the small tab.
 *
 * Styles are applied inline so a phone that still holds an older stylesheet
 * shows the same tabs.
 */

/**
 * @param {HTMLElement} el
 * @param {Record<string, string>} styles
 */
function setStyles(el, styles) {
  for (const [prop, value] of Object.entries(styles)) {
    el.style.setProperty(prop, value, 'important');
  }
}

/**
 * @param {{
 *   button: HTMLButtonElement,
 *   label: string,
 *   bottom: string,
 *   background: string,
 *   color: string,
 *   border: string,
 *   onOpen: () => void,
 * }} opts
 */
export function bindMobileEdgeTab(opts) {
  const { button, label, bottom, background, color, border, onOpen } = opts;
  const wrap = document.createElement('div');
  wrap.className = 'mobile-edge-tab';
  button.before(wrap);
  wrap.append(button);

  const labelEl = document.createElement('span');
  labelEl.className = 'mobile-edge-tab__label';
  labelEl.textContent = label;
  button.replaceChildren(labelEl);

  const collapse = document.createElement('button');
  collapse.type = 'button';
  collapse.className = 'mobile-edge-tab__collapse';
  collapse.textContent = '›';
  collapse.setAttribute('aria-label', `Collapse ${label}`);
  collapse.title = `Collapse ${label}`;
  wrap.append(collapse);

  let expanded = false;

  function paint() {
    setStyles(wrap, {
      position: 'fixed',
      right: '0',
      bottom,
      'z-index': '9998',
      display: 'flex',
      'align-items': 'center',
      gap: '0',
    });

    setStyles(button, {
      position: 'relative',
      right: 'auto',
      bottom: 'auto',
      display: 'flex',
      'align-items': 'center',
      'justify-content': 'center',
      width: expanded ? 'auto' : '22px',
      'min-width': expanded ? '64px' : '22px',
      height: expanded ? '40px' : '52px',
      padding: expanded ? '0 14px' : '4px 0',
      border: `1px solid ${border}`,
      'border-right': expanded ? `1px solid ${border}` : '0',
      'border-radius': expanded ? '20px 0 0 20px' : '8px 0 0 8px',
      'writing-mode': expanded ? 'horizontal-tb' : 'vertical-rl',
      'text-orientation': 'mixed',
      background,
      color,
      'font-size': '12px',
      'font-weight': '700',
      'letter-spacing': '0.04em',
      'box-shadow': '0 4px 14px rgba(0, 0, 0, 0.45)',
      cursor: 'pointer',
    });

    setStyles(collapse, {
      display: expanded ? 'flex' : 'none',
      'align-items': 'center',
      'justify-content': 'center',
      width: '28px',
      height: '40px',
      padding: '0',
      border: `1px solid ${border}`,
      'border-left': '0',
      'border-right': '0',
      'border-radius': '0',
      background,
      color,
      'font-size': '18px',
      'font-weight': '700',
      'line-height': '1',
      'box-shadow': '0 4px 14px rgba(0, 0, 0, 0.45)',
      cursor: 'pointer',
    });

    button.classList.toggle('is-expanded', expanded);
    button.setAttribute('aria-expanded', String(expanded));
    button.setAttribute('aria-label', expanded ? `Open ${label}` : `Expand ${label}`);
    wrap.classList.toggle('is-expanded', expanded);
  }

  function setExpanded(next) {
    expanded = next;
    paint();
  }

  button.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (!expanded) {
      setExpanded(true);
      return;
    }
    onOpen();
  });

  collapse.addEventListener('click', (ev) => {
    ev.stopPropagation();
    setExpanded(false);
  });

  document.addEventListener('pointerdown', (ev) => {
    if (!expanded) return;
    const target = ev.target;
    if (target instanceof Node && wrap.contains(target)) return;
    if (target instanceof Element && target.closest('.daily-scratch-mobile-sheet, .dev-request-mobile-sheet')) return;
    setExpanded(false);
  });

  paint();

  return {
    collapse: () => setExpanded(false),
    isExpanded: () => expanded,
  };
}
