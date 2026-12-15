/**
 * Card-safe preview of an email excerpt. Strips CSS leaks and HTML entities
 * so Daily Summary blurbs stay sentences.
 * @param {string} raw
 * @param {number} [maxLen]
 */
export function presentEmailPreview(raw, maxLen = 400) {
  let s = String(raw || '');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<style[\s\S]*?<\/style>/gi, ' ');
  s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  s = s.replace(/<[^>]+>/g, ' ');
  s = s.replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
    const code = parseInt(hex, 16);
    return Number.isFinite(code) ? String.fromCodePoint(code) : '';
  });
  s = s.replace(/&#(\d+);?/g, (_, dec) => {
    const code = parseInt(dec, 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : '';
  });
  s = s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#0*39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
  s = s.replace(/\/\*[\s\S]*?\*\//g, ' ');
  s = s.replace(/\/\*[\s\S]*$/g, ' ');
  s = s.replace(/@(?:font-face|media|import)\b\s*\{(?:[^{}]|\{[^{}]*\})*\}/gi, ' ');
  const prop = /\b(?:font-family|font-weight|font-size|color|margin|padding|text-decoration|display)\s*:/i;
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
  s = s.replace(/@(?:font-face|media|import)\b/gi, ' ');
  s = s.replace(/[\u00ad\u034f\u200b-\u200f\u202a-\u202e\u2060\ufeff\u00a0]/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  if (/@(?:font-face|media)\b|&#x?[0-9a-f]+;|<\/?[a-z]/i.test(s)) return '';
  const max = Number(maxLen);
  if (Number.isFinite(max) && max > 0 && s.length > max) s = s.slice(0, max).trim();
  return s;
}
