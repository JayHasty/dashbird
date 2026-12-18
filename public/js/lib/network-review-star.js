/**
 * Temporary review star drawn on a contact's name.
 * A gold ★ — not the events favorite heart, and not the enrichment warning badge.
 */

/**
 * @param {object | null | undefined} contact
 */
export function contactHasReviewStar(contact) {
  return contact?.reviewStar === true;
}

/**
 * @param {object} contact
 * @param {(contact: object) => void} [onClear]
 */
export function createReviewStarButton(contact, onClear) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'network-review-star';
  btn.textContent = '★';
  const reason = String(contact?.reviewStarReason || '').trim();
  const why = reason || 'Marked for review';
  btn.title = `${why}. Click to clear.`;
  btn.setAttribute('aria-label', `Review star: ${why}`);
  btn.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
  });
  btn.addEventListener('mousedown', (e) => {
    e.stopPropagation();
  });
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (typeof onClear === 'function') onClear(contact);
  });
  return btn;
}

/**
 * Put a review star at the start of a name element when the contact is flagged.
 * @param {HTMLElement | null | undefined} nameEl
 * @param {object | null | undefined} contact
 * @param {(contact: object) => void} [onClear]
 */
export function mountReviewStar(nameEl, contact, onClear) {
  if (!nameEl) return;
  nameEl.querySelector(':scope > .network-review-star')?.remove();
  nameEl.classList.remove('network-review-star-host');
  if (!contactHasReviewStar(contact)) return;
  nameEl.classList.add('network-review-star-host');
  nameEl.prepend(createReviewStarButton(contact, onClear));
}
