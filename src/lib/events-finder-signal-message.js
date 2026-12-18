/**
 * Pure Signal message shaping. No network, so tests can import this file alone.
 */

const EVENTISH =
  /\b(tonight|tomorrow|today|this\s+(week|weekend|friday|saturday|sunday|monday|tuesday|wednesday|thursday)|next\s+\w+|rsvp|tickets?|doors|meetup|party|show|concert|market|jam|workshop|festival|happy hour|\d{1,2}:\d{2}|\d{1,2}\s*(am|pm)|\d{1,2}[/-]\d{1,2}|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i;

/**
 * @param {unknown} id
 */
export function signalGroupKey(id) {
  return String(id || '').trim().replace(/\s+/g, '').replace(/=+$/g, '');
}

/**
 * @param {string} groupId
 * @param {string[]} allowed
 */
export function signalGroupAllowed(groupId, allowed) {
  const key = signalGroupKey(groupId);
  if (!key) return false;
  return (Array.isArray(allowed) ? allowed : []).some((id) => signalGroupKey(id) === key);
}

/**
 * @param {unknown} envelope
 */
function messageBody(envelope) {
  if (!envelope || typeof envelope !== 'object') return null;
  const row = /** @type {Record<string, unknown>} */ (envelope);
  if (row.dataMessage && typeof row.dataMessage === 'object') return row.dataMessage;
  const sync = row.syncMessage;
  if (sync && typeof sync === 'object') {
    const sent = /** @type {Record<string, unknown>} */ (sync).sentMessage;
    if (sent && typeof sent === 'object') return sent;
  }
  return null;
}

/**
 * Pull a group post out of a signal-cli receive payload. DMs, receipts, and typing are ignored.
 * @param {unknown} payload
 */
export function extractSignalInbound(payload) {
  const root = payload && typeof payload === 'object' ? /** @type {Record<string, unknown>} */ (payload) : {};
  const envelope = root.envelope && typeof root.envelope === 'object'
    ? /** @type {Record<string, unknown>} */ (root.envelope)
    : root;
  const dataRaw = messageBody(envelope);
  if (!dataRaw || typeof dataRaw !== 'object') return null;
  const data = /** @type {Record<string, unknown>} */ (dataRaw);
  const groupInfo = data.groupInfo && typeof data.groupInfo === 'object'
    ? /** @type {Record<string, unknown>} */ (data.groupInfo)
    : null;
  const groupId = String(groupInfo?.groupId || '').trim();
  if (!groupId) return null;
  const text = String(data.message || '').trim();
  const attachments = (Array.isArray(data.attachments) ? data.attachments : [])
    .filter((item) => item && typeof item === 'object')
    .map((item) => {
      const row = /** @type {Record<string, unknown>} */ (item);
      return {
        id: String(row.id || row.storedFilename || '').trim(),
        contentType: String(row.contentType || '').trim(),
        width: Number(row.width) || 0,
        height: Number(row.height) || 0,
      };
    })
    .filter((item) => item.id);
  const timestamp = Number(data.timestamp || envelope.timestamp);
  return {
    account: String(root.account || '').trim(),
    groupId,
    text,
    attachments,
    timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
    sender: String(envelope.sourceName || envelope.sourceNumber || envelope.source || '').trim(),
  };
}

/**
 * Skip chatter that is not a flyer, a link, or date-shaped.
 * @param {{ text?: string, attachments?: Array<{ contentType?: string, width?: number, height?: number }> }} inbound
 */
/**
 * A weekday header line ("Wed", "Thursday 16th") starts another event in one post.
 * @param {string} line
 */
function signalDayHeader(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed || trimmed.length > 42) return false;
  return /^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*(?:\s+\d{1,2}(?:st|nd|rd|th)?)?(?:\s*[:.\-–].*)?$/i.test(trimmed);
}

/**
 * Split a Cool Happenings style post into one blob per weekday.
 * A single event that merely mentions a day stays one blob.
 * @param {string} text
 * @returns {string[]}
 */
export function splitSignalDayBlocks(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return [];
  /** @type {string[][]} */
  const groups = [];
  /** @type {string[]} */
  let current = [];
  let headers = 0;
  for (const line of raw.split('\n')) {
    if (signalDayHeader(line) && current.some((row) => row.trim())) {
      groups.push(current);
      current = [line];
      headers += 1;
    } else {
      if (signalDayHeader(line)) headers += 1;
      current.push(line);
    }
  }
  if (current.length) groups.push(current);
  if (headers < 2) return [raw];
  return groups
    .map((rows) => rows.join('\n').trim())
    .filter((block) => block.length > 8);
}

/**
 * A Fuckup Nights newsletter with no show time is not an event.
 * @param {string} text
 */
export function signalLooksLikeNewsletter(text) {
  const body = String(text || '');
  if (!/fuckup nights/i.test(body)) return false;
  return !/\b\d{1,2}:\d{2}\b|\b\d{1,2}\s*(?:am|pm)\b|\b(?:doors|rsvp|tickets)\b/i.test(body);
}

export function signalMessageWorthParsing(inbound) {
  const text = String(inbound?.text || '').trim();
  const images = (inbound?.attachments || []).filter((item) => {
    const type = String(item?.contentType || '');
    if (!type.startsWith('image/')) return false;
    const w = Number(item.width) || 0;
    const h = Number(item.height) || 0;
    if (w && h && w < 180 && h < 180) return false;
    return true;
  });
  if (images.length) return true;
  if (/https?:\/\//i.test(text)) return true;
  if (text.length < 8) return false;
  return EVENTISH.test(text);
}

/**
 * Group title is the first protobuf field in signal-cli's stored group blob.
 * @param {Uint8Array | Buffer | null | undefined} blob
 */
export function signalGroupTitle(blob) {
  const buf = blob ? Buffer.from(blob) : Buffer.alloc(0);
  if (buf.length < 2 || buf[0] !== 0x12) return '';
  const len = buf[1];
  if (len < 1 || len > 100 || 2 + len > buf.length) return '';
  const text = buf.subarray(2, 2 + len).toString('utf8').replace(/\s+/g, ' ').trim();
  if (!text || text.includes('\uFFFD') || /[\u0000-\u001f]/.test(text)) return '';
  return text;
}

/**
 * @param {object} event
 */
export function isSignalIntakeEvent(event) {
  if (String(event?.source || '').trim().toLowerCase() === 'signal') return true;
  return String(event?.id || '').trim().startsWith('signal:');
}
