/**
 * Deterministic Daily Summary exclusions from the markdown ingestion guide.
 * Never show / Soft skip / Prefer less are enforced in code (LLM guide is advisory only).
 */

/** Keep in sync with GUIDE_SECTION_KEYS in gmail-daily-summary-guide-store.js */
const SECTION_HEADINGS = {
  show_these: '## Show these (important)',
  soft_skip: '## Soft skip',
  never_show: '## Never show',
  prefer_more: '### Prefer more like this',
  prefer_less: '### Prefer less like this',
};

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'your', 'you', 'are', 'was', 'have',
  'not', 'no', 'mail', 'email', 'similar', 'like', 'need', 'needed', 'action', 'when', 'where',
  'only', 'also', 'into', 'over', 'than', 'then', 'them', 'these', 'those', 'does', 'did',
  'require', 'requires', 'required', 'reply', 'decision', 'notifications', 'notification',
  'updates', 'update', 'confirmations', 'confirmation', 'notices', 'notice',
]);

/** Generic words inside a guide bullet — the nouns beside them are the signal. */
const CLAUSE_FILLER = new Set([
  'notices', 'notice', 'notifications', 'notification', 'emails', 'email',
  'alerts', 'alert', 'messages', 'message', 'reminders', 'reminder',
  'offers', 'offer', 'mail', 'fyi', 'required', 'require', 'requires',
  'review', 'needed', 'please', 'dont', 'show', 'hide', 'skip',
  'platforms', 'platform', 'services', 'service', 'indicating',
  'include', 'includes', 'including', 'user', 'users', 'such', 'example',
  'weak', 'only', 'skim', 'automated', 'these', 'those', 'with',
  'that', 'this', 'your', 'from', 'about', 'just', 'when', 'where',
]);

/**
 * A real ask overrides "no reply needed" noise. Review-your-statement FYI does not.
 * @type {RegExp}
 */
const REAL_ASK_RE =
  /\b(action required|response required|reply required|please (reply|respond|pay|sign|complete|submit|confirm)|payment due|past due|amount due|pay (this|by|now)|due by|respond by|reply by|respond to|wasn[''\u2019]t you|if (this |it )?wasn[''\u2019]t you|if you did(?:n[''\u2019]?t| not)|did not (request|authorize|add|change)|unrecognized (charge|device|login|sign[- ]?in)|dispute|signature required|sign (?:the|this|your)|needs your (?:reply|response|signature|decision)|service (?:will be |is )?suspend|payment failed|account (?:is |will be )?locked)\b/i;

/**
 * Learned from Jay's Daily Summary notes: mail that looks financial or
 * "important" but does not need a reply or a decision.
 * @type {Array<[string, RegExp]>}
 */
const NO_REPLY_RULES = [
  [
    'receipt',
    /\b(your receipt|receipt from|payment receipt|e-?receipt|here'?s your receipt|paid on|you paid|payment (?:has been |was )?sent|you sent (?:a )?(?:payment|money|\$)|transfer (?:request )?(?:is |was )?processing|your transfer request|money (?:has been |was )?sent|payment received|you received (?:a )?payment|thanks for your (?:payment|order|purchase))\b/i,
  ],
  [
    'statement',
    /\b(account (?:summary|statement)|bank statement|credit card statement|card statement|statement is (?:ready|available)|monthly statement|premium bill is available|your (?:monthly )?(?:premium )?bill is (?:now )?available|billing statement|review your [\w\s']{0,40}account summary)\b/i,
  ],
  [
    'account_change',
    /\b(added a new email|new email address|email address (?:was |has been )?(?:added|changed|updated|removed)|password (?:was |has been )?(?:changed|updated)|phone number (?:was |has been )?(?:added|changed|updated)|you(?:'|’)ve added a new)\b/i,
  ],
  [
    'appointment',
    /\b(appointment (?:reminder|confirmation|confirmed)|reminder: your appointment|upcoming appointment|your upcoming (?:visit|appointment))\b/i,
  ],
  [
    'review_request',
    /\b(write a review|leave a review|rate your (?:order|purchase|recent|stay|experience)|review your (?:recent )?purchase|how (?:was|did) your (?:order|stay|delivery))\b/i,
  ],
  [
    'terms',
    /\b(terms (?:and|&) conditions|privacy policy|we(?:'|’)ve updated our (?:terms|privacy|policy)|policy update|legal terms)\b/i,
  ],
  [
    'renewal',
    /\b(renewing soon|will automatically renew|auto-?renew|membership (?:renewal|expiration|is expiring|expires)|subscription (?:renewal|will renew|is renewing)|your (?:plan|membership) (?:will |is )?expir)\b/i,
  ],
  [
    'pickup',
    /\b(prescription(?:s)? (?:is |are )?(?:ready|available)|ready for (?:pickup|pick-up)|pick[- ]?up your (?:prescription|order|medication))\b/i,
  ],
  [
    'refund_fyi',
    /\b(your refund|refund (?:has been |was )?(?:issued|processed)|order (?:has been |was )?cancell?ed|cancellation confirmation)\b/i,
  ],
];

/**
 * @param {string} append
 */
function normalizePatternKey(append) {
  return String(append || '')
    .replace(/^-\s*/, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {string} a
 * @param {string} b
 */
function patternSimilarity(a, b) {
  const ta = new Set(
    normalizePatternKey(a)
      .split(' ')
      .filter((w) => w.length > 2 && !STOP_WORDS.has(w)),
  );
  const tb = new Set(
    normalizePatternKey(b)
      .split(' ')
      .filter((w) => w.length > 2 && !STOP_WORDS.has(w)),
  );
  if (!ta.size || !tb.size) {
    return normalizePatternKey(a) === normalizePatternKey(b) ? 1 : 0;
  }
  let inter = 0;
  for (const t of ta) {
    if (tb.has(t)) inter += 1;
  }
  return inter / Math.min(ta.size, tb.size);
}

/**
 * @typedef {{
 *   show_these: string[],
 *   soft_skip: string[],
 *   never_show: string[],
 *   prefer_more: string[],
 *   prefer_less: string[],
 * }} ParsedGuideSections
 */

/**
 * @param {string} markdown
 * @param {string} heading
 */
function sectionBullets(markdown, heading) {
  const text = String(markdown || '');
  const idx = text.indexOf(heading);
  if (idx < 0) return [];
  const after = idx + heading.length;
  const rest = text.slice(after);
  const next = rest.search(/\n(?:##|###)\s+/);
  const body = next >= 0 ? rest.slice(0, next) : rest;
  return body
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('-'))
    .map((l) => l.replace(/^-\s*/, '').trim())
    .filter((l) => l && !l.startsWith('(') && !/^none\b/i.test(l) && !l.includes('<!--'));
}

/**
 * @param {string} [markdown]
 * @returns {ParsedGuideSections}
 */
export function parseGuideSections(markdown) {
  const text = String(markdown || '');
  return {
    show_these: sectionBullets(text, SECTION_HEADINGS.show_these),
    soft_skip: sectionBullets(text, SECTION_HEADINGS.soft_skip),
    never_show: sectionBullets(text, SECTION_HEADINGS.never_show),
    prefer_more: sectionBullets(text, SECTION_HEADINGS.prefer_more),
    prefer_less: sectionBullets(text, SECTION_HEADINGS.prefer_less),
  };
}

/**
 * @param {{
 *   title?: string,
 *   company?: string,
 *   detail?: string,
 *   sources?: Array<{ subject?: string, from?: string }>,
 * }} item
 */
export function dailySummaryItemMatchBlob(item) {
  return [
    item?.company,
    item?.title,
    item?.detail,
    ...(Array.isArray(item?.sources)
      ? item.sources.flatMap((s) => [s?.subject, s?.from])
      : []),
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * @param {string} text
 */
function contentTokens(text) {
  return normalizePatternKey(text)
    .split(' ')
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w));
}

/**
 * Split a guide bullet into OR-clauses ("receipts and shipping notices" → two).
 * @param {string} bullet
 */
function bulletClauses(bullet) {
  return String(bullet || '')
    .replace(/^-\s*/, '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .split(/\b(?:and|or)\b|[,;/|]/)
    .map((part) => part.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((part) => part.length > 2);
}

/**
 * @param {string} clause
 * @param {string} blob normalized item text
 */
function clauseMatches(clause, blob) {
  const all = contentTokens(clause);
  if (!all.length) return false;
  const specific = all.filter((token) => !CLAUSE_FILLER.has(token));
  const tokens = specific.length ? specific : all;
  if (tokens.length === 1) {
    // "paypal" / "money" alone are too broad. "receipt" / "newsletter" are not.
    return tokens[0].length >= 7 && blob.includes(tokens[0]);
  }
  const hits = tokens.filter((token) => blob.includes(token)).length;
  if (hits === tokens.length) return true;
  return hits >= 2 && hits / tokens.length >= 0.5;
}

/**
 * True when a guide bullet pattern plausibly describes this item.
 * Long notes match on their specific nouns ("receipt notices" → receipt),
 * not on a percentage of filler words like "notifications" and "action".
 * @param {string} bullet
 * @param {string} itemBlob
 */
export function guideBulletMatchesItem(bullet, itemBlob) {
  const pattern = normalizePatternKey(bullet);
  const blob = normalizePatternKey(itemBlob);
  if (!pattern || !blob) return false;

  if (bulletClauses(bullet).some((clause) => clauseMatches(clause, blob))) return true;

  const tokens = contentTokens(pattern);
  if (!tokens.length) return blob.includes(pattern);
  if (tokens.length <= 2) return tokens.every((token) => blob.includes(token));
  const hits = tokens.filter((token) => blob.includes(token)).length;
  if (hits / tokens.length >= 0.45) return true;
  return patternSimilarity(pattern, blob) >= 0.5;
}

/**
 * No-reply transactional mail from Jay's ingestion notes.
 * Real asks (payment due, please reply, "wasn't you") stay visible.
 * @param {string} blob
 * @returns {string | null}
 */
export function noReplyNoiseReason(blob) {
  const t = String(blob || '');
  if (!t.trim()) return null;
  if (REAL_ASK_RE.test(t)) return null;
  for (const [code, re] of NO_REPLY_RULES) {
    if (re.test(t)) return code;
  }
  if (/\b(ozempic|peptides?|pharmaceutical)\b/i.test(t)) return 'promo';
  return null;
}

/**
 * @param {string} itemBlob
 * @param {string[]} bullets
 */
function anyBulletMatches(itemBlob, bullets) {
  for (const bullet of bullets || []) {
    if (guideBulletMatchesItem(bullet, itemBlob)) return bullet;
  }
  return null;
}

/**
 * Built-in hard excludes that should never depend on LLM compliance.
 * @param {string} blob
 * @returns {string | null}
 */
export function builtInNoiseExcludeReason(blob) {
  const t = String(blob || '').toLowerCase();
  if (!t.trim()) return null;

  // Hard sender-domain blocks (never depend on guide / LLM).
  if (/@westernp\.com\b/.test(t)) {
    return 'blocked_domain';
  }

  if (
    /\b(track(ing)?\s+(your\s+)?(package|order|shipment|item)|out for delivery|package\s+(has\s+)?(been\s+)?(shipped|delivered|arrived)|shipping\s+(confirm|notif|update|status)|shipment\s+confirm|deliver(y|ed)\s+(confirm|notif|update)|packages?\s+have\s+been\s+(shipped|delivered))\b/.test(
      t,
    )
  ) {
    return 'shipping';
  }

  if (
    /\b(slack)\b/.test(t)
    && /\b(unread|new messages?|channel updates?|#\w+)/.test(t)
  ) {
    return 'slack_unread';
  }

  if (
    /\b(google\s+calendar|calendar-notification@google\.com|calendar\s+(event|notif|invite|reminder)|prepare for .{0,40} meeting)\b/.test(
      t,
    )
    && !/\b(reschedule|need(s)? (a |my )?reply|rsvp)\b/.test(t)
  ) {
    return 'calendar_noise';
  }

  if (
    /\b((new\s+)?sign[- ]?in\s+(alert|activity|notif|attempt)|login\s+(alert|attempt|activity)|security\s+(alert|activity|notif)|recent\s+sign[- ]?in)\b/.test(
      t,
    )
  ) {
    return 'security_fyi';
  }

  const noReply = noReplyNoiseReason(t);
  if (noReply) return noReply;

  if (
    /\b(newsletter|mailing list|%\s*off|limited time|shop now|deal of the day|unsubscribe|coupon|ends today|flash sale|give up to \$|get up to \$|substack\.com|view this post on the web)\b/.test(
      t,
    )
    && !/\b(invoice|payment due|past due|contract|deadline|sign (the|this)|please reply)\b/.test(t)
  ) {
    return 'promo';
  }

  return null;
}

/**
 * Guide-driven exclude. Never show always wins.
 * Soft skip + Prefer less omit unless a Show these / Prefer more line also matches.
 * @param {{
 *   title?: string,
 *   company?: string,
 *   detail?: string,
 *   sources?: Array<{ subject?: string, from?: string }>,
 * }} item
 * @param {string} [guideMarkdown]
 * @returns {string | null} reason code
 */
export function guideExcludeReason(item, guideMarkdown = '') {
  const blob = dailySummaryItemMatchBlob(item);
  if (!blob.trim()) return null;

  const builtin = builtInNoiseExcludeReason(blob);
  if (builtin) return builtin;

  const guide = String(guideMarkdown || '').trim();
  if (!guide) return null;

  const sections = parseGuideSections(guide);
  const neverHit = anyBulletMatches(blob, sections.never_show);
  if (neverHit) return 'never_show';

  const showHit =
    anyBulletMatches(blob, sections.show_these)
    || anyBulletMatches(blob, sections.prefer_more);
  if (showHit) return null;

  const softHit =
    anyBulletMatches(blob, sections.soft_skip)
    || anyBulletMatches(blob, sections.prefer_less);
  if (softHit) return 'soft_skip';

  return null;
}
