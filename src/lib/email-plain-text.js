/**
 * Turn MIME / HTML mail into readable prose for Daily Summary.
 * PayPal and airline mail often leak CSS and numeric entities into text/plain.
 */

const NAMED_ENTITIES = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  hellip: '…',
  mdash: '—',
  ndash: '–',
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
  bull: '•',
  copy: '©',
  reg: '®',
  trade: '™',
};

const CSS_PROP =
  'font-family|font-weight|font-size|font-style|color|background(?:-color)?|margin|padding|line-height|text-decoration|mso-[a-z-]+|display|width|height|border|letter-spacing|text-size-adjust';

/**
 * @param {number} code
 */
function safeChar(code) {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return '';
  if (code < 32 && code !== 9 && code !== 10 && code !== 13) return ' ';
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

/**
 * @param {string} input
 */
export function decodeHtmlEntities(input) {
  let s = String(input || '');
  for (let i = 0; i < 2; i += 1) {
    const next = s
      .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => safeChar(parseInt(hex, 16)))
      .replace(/&#(\d+);?/g, (_, dec) => safeChar(parseInt(dec, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => {
        const key = String(name || '').toLowerCase();
        return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, key)
          ? NAMED_ENTITIES[key]
          : match;
      });
    if (next === s) break;
    s = next;
  }
  return s;
}

/**
 * Remove @font-face / @media blocks without eating the sentence that follows.
 * @param {string} input
 */
function stripAtRules(input) {
  const s = String(input || '');
  const atRe = /@(?:font-face|media|import|charset|keyframes)\b/gi;
  let out = '';
  let last = 0;
  let match;
  while ((match = atRe.exec(s))) {
    const start = match.index;
    out += s.slice(last, start);
    const brace = s.indexOf('{', atRe.lastIndex);
    if (brace < 0 || brace - start > 180) {
      last = start + match[0].length;
      continue;
    }
    let depth = 0;
    let k = brace;
    for (; k < s.length; k += 1) {
      if (s[k] === '{') depth += 1;
      else if (s[k] === '}') {
        depth -= 1;
        if (depth === 0) {
          k += 1;
          break;
        }
      }
    }
    if (depth !== 0) {
      last = start + match[0].length;
      continue;
    }
    last = k;
    atRe.lastIndex = k;
  }
  out += s.slice(last);
  return out;
}

/**
 * Drop stylesheet fragments that leaked out of <style> into the plain body.
 * Keeps the sentence in front of an @font-face block.
 * @param {string} input
 */
export function stripLeakedCss(input) {
  let s = String(input || '');
  s = s.replace(/\/\*[\s\S]*?\*\//g, ' ');
  s = s.replace(/\/\*[\s\S]*$/g, ' ');
  s = stripAtRules(s);

  const prop = new RegExp(`\\b(?:${CSS_PROP})\\s*:`, 'i');
  s = s.replace(
    /(^|\s)([^\s{}][^{}]{0,140}?)\s*\{([^{}]*)\}/g,
    (full, lead, selector, body) => {
      if (!prop.test(body)) return full;
      const words = String(selector || '').trim().split(/\s+/).filter(Boolean);
      const cssy = /[#.[\]@:+>,]/.test(selector) || words.length <= 3;
      if (!cssy) return full;
      return lead ? `${lead} ` : ' ';
    },
  );
  s = s.replace(new RegExp(`\\b(?:${CSS_PROP})\\s*:[^;{}]*(?:;|$)`, 'gi'), ' ');
  s = s.replace(
    /(^|\s)([^\s{}][^{}]{0,140}?)\s*\{\s*\}/g,
    (full, lead, selector) => {
      const words = String(selector || '').trim().split(/\s+/).filter(Boolean);
      const cssy = /[#.[\]@:+>,]/.test(selector) || words.length <= 3;
      if (!cssy) return full;
      return lead ? `${lead} ` : ' ';
    },
  );
  s = s.replace(/@(?:font-face|media|import|charset|keyframes)\b/gi, ' ');
  return s;
}

/**
 * True when leftover text is still stylesheet / markup, not a sentence.
 * @param {string} text
 */
export function looksLikeMarkupGarbage(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  if (/<\/?[a-z][^>]*>/i.test(s)) return true;
  if (/&#x?[0-9a-f]+;/i.test(s)) return true;
  const letters = (s.match(/[a-z]/gi) || []).length;
  const markup = (s.match(/[{}<>@]|font-family|!important/gi) || []).length;
  return markup >= 2 && markup * 6 > letters;
}

/**
 * @param {string} raw
 * @param {{ maxLen?: number }} [opts]
 */
export function cleanEmailPlainText(raw, opts = {}) {
  let s = String(raw || '');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  s = s.replace(/<style[\s\S]*?<\/style>/gi, ' ');
  s = s.replace(/<head[\s\S]*?<\/head>/gi, ' ');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/p>/gi, '\n');
  s = s.replace(/<[^>]+>/g, ' ');
  s = decodeHtmlEntities(s);
  s = stripLeakedCss(s);
  s = s.replace(
    /[\u00ad\u034f\u180e\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060\u2066-\u2069\ufeff\u00a0]/g,
    ' ',
  );
  s = s.replace(/\s+/g, ' ').trim();
  const max = Number(opts.maxLen);
  if (Number.isFinite(max) && max > 0 && s.length > max) {
    s = s.slice(0, max).trim();
  }
  return s;
}

/**
 * Prose safe to show on a card. Empty when the body is only markup.
 * @param {string} raw
 * @param {number} [maxLen]
 */
export function presentEmailText(raw, maxLen = 400) {
  const cleaned = cleanEmailPlainText(raw, { maxLen });
  if (!cleaned || looksLikeMarkupGarbage(cleaned)) return '';
  return cleaned;
}
