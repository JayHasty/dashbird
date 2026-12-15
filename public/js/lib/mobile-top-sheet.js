/**
 * Pin a mobile sheet to the visible viewport so the on-screen keyboard
 * does not cover it. Returns a stop function.
 * @param {HTMLElement} sheet
 * @returns {() => void}
 */
export function bindSheetToVisibleViewport(sheet) {
  const vv = window.visualViewport;

  function apply() {
    const top = vv ? Math.max(0, vv.offsetTop) : 0;
    const height = vv
      ? Math.max(200, Math.round(vv.height))
      : Math.round(window.innerHeight * 0.5);
    sheet.style.top = `${top}px`;
    sheet.style.height = `${height}px`;
    sheet.style.maxHeight = `${height}px`;
  }

  apply();
  if (vv) {
    vv.addEventListener('resize', apply);
    vv.addEventListener('scroll', apply);
  }
  window.addEventListener('resize', apply);

  return () => {
    if (vv) {
      vv.removeEventListener('resize', apply);
      vv.removeEventListener('scroll', apply);
    }
    window.removeEventListener('resize', apply);
    sheet.style.top = '';
    sheet.style.height = '';
    sheet.style.maxHeight = '';
  };
}
