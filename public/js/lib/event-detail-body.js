/**
 * Body of the event detail sheet opened from a card tap.
 * External pages stay real anchors so a phone can follow them.
 */
import { formatEventCardWhen } from './event-card-when.js';
import { isVideoHost } from './event-announcement-repair.js';

/**
 * @param {object} ev
 * @returns {{ href: string, label: string }[]}
 */
export function eventDetailLinks(ev) {
  const pool = [
    ev?.url,
    ev?.raw?.previousUrl,
    ...(Array.isArray(ev?.raw?.followUrls) ? ev.raw.followUrls : []),
    ...(Array.isArray(ev?.raw?.urls) ? ev.raw.urls : []),
  ];
  /** @type {{ href: string, label: string, video: boolean, score: number }[]} */
  const found = [];
  const seen = new Set();
  for (const raw of pool) {
    const href = String(raw || '').trim();
    if (!href || href.includes('mail.google.com')) continue;
    const key = href.split('#')[0];
    if (seen.has(key)) continue;
    seen.add(key);
    let host = '';
    let path = '/';
    try {
      const url = new URL(href);
      host = url.hostname.replace(/^www\./, '').toLowerCase();
      path = url.pathname || '/';
    } catch {
      continue;
    }
    const video = isVideoHost(href);
    let label = 'Website';
    let score = 40;
    if (video) {
      label = 'Announcement video';
      score = 1;
    } else if (host === 'bonobofest.com' || host.endsWith('.bonobofest.com')) {
      label = /\/tickets/i.test(path) ? 'Tickets' : 'Event page';
      score = /\/tickets/i.test(path) ? 100 : 90;
    } else if (host.endsWith('partiq.co') && /\/party\//i.test(path)) {
      label = 'Tickets';
      score = 96;
    } else if (host === 'mailchi.mp' || host.includes('list-manage.com')) {
      score = 2;
      continue;
    }
    found.push({ href: key, label, video, score });
  }
  found.sort((a, b) => b.score - a.score);
  /** @type {{ href: string, label: string }[]} */
  const out = [];
  let page = false;
  let video = false;
  for (const link of found) {
    if (link.video) {
      if (video) continue;
      video = true;
    } else {
      if (page) continue;
      page = true;
    }
    out.push({ href: link.href, label: link.label });
  }
  return out;
}

/**
 * @param {object} ev
 * @returns {HTMLElement}
 */
export function buildEventDetailBody(ev) {
  const wrap = document.createElement('div');
  wrap.className = 'events-finder__event-detail';

  const when = document.createElement('p');
  when.className = 'events-finder__event-detail-when';
  when.textContent = formatEventCardWhen(ev);
  wrap.append(when);

  const placeBits = [ev?.venue, ev?.city]
    .map((part) => String(part || '').trim())
    .filter((part) => part && !/^unknown$/i.test(part));
  if (placeBits.length) {
    const place = document.createElement('p');
    place.className = 'events-finder__event-detail-place';
    place.textContent = placeBits.join(' · ');
    wrap.append(place);
  }

  const desc = String(ev?.description || ev?.raw?.snippet || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (desc) {
    const blurb = document.createElement('p');
    blurb.className = 'events-finder__event-detail-desc';
    blurb.textContent = desc.slice(0, 500);
    wrap.append(blurb);
  }

  const links = eventDetailLinks(ev);
  if (links.length) {
    const row = document.createElement('div');
    row.className = 'events-finder__event-detail-links';
    for (const link of links) {
      const anchor = document.createElement('a');
      anchor.className = 'events-finder__event-detail-link';
      anchor.href = link.href;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      anchor.textContent = link.label;
      row.append(anchor);
    }
    wrap.append(row);
  }

  return wrap;
}
