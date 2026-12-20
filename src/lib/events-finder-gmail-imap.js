/**
 * Gmail intake via IMAP + App Password (bypasses broken OAuth consent UI).
 */
import { ImapFlow } from 'imapflow';
import PostalMime from 'postal-mime';
import {
  eventsFromGmailMessage,
  GMAIL_EVENTS_LOOKBACK_DAYS,
  gmailEventsQuery,
  normalizeGmailAddress,
} from './events-finder-gmail.js';
import { cleanEmailPlainText } from './email-plain-text.js';
import { expandGmailMessagesWithMultipleEvents } from './events-finder-multi-event.js';
import {
  eventsIngestWindowDays,
  filterEventsToIngestWindow,
} from './events-finder-window.js';

/**
 * ImapFlow emits 'error' on socket reset after the awaiter has settled.
 * Without a listener, that becomes an unhandled 'error' and kills Node.
 * @param {string} email
 * @param {string} appPassword
 */
function createImapClient(email, appPassword) {
  const client = new ImapFlow({
    host: 'imap.gmail.com',
    port: 993,
    secure: true,
    auth: { user: email, pass: appPassword },
    logger: false,
  });
  client.on('error', (err) => {
    const code = err?.code || '';
    const msg = String(err?.message || err || 'imap_error').slice(0, 160);
    console.warn(`[gmail-imap] ${code || 'error'}: ${msg}`);
  });
  return client;
}

/**
 * @param {string} s
 */
function b64urlEncode(s) {
  return Buffer.from(String(s || ''), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * @param {any} addrList
 */
function formatAddressList(addrList) {
  if (typeof addrList === 'string') return addrList.trim();
  const list = Array.isArray(addrList)
    ? addrList
    : addrList && typeof addrList === 'object'
      ? [addrList]
      : [];
  if (!list.length) return '';
  return list
    .map((a) => {
      const email = a?.address || a?.email || '';
      const name = a?.name || '';
      if (name && email) return `${name} <${email}>`;
      return email || name || '';
    })
    .filter(Boolean)
    .join(', ');
}

/**
 * Build a Gmail-API-shaped message so eventsFromGmailMessage can reuse parse logic.
 * @param {{ uid: number|string, parsed: any, envelope?: any }} opts
 */
function toGmailMessageShape({ uid, parsed, envelope }) {
  const subject = parsed?.subject || envelope?.subject || '(no subject)';
  const from = formatAddressList(parsed?.from)
    || formatAddressList(parsed?.sender)
    || formatAddressList(envelope?.from)
    || '';
  const dateVal = parsed?.date
    || (envelope?.date ? new Date(envelope.date).toUTCString() : '');
  const headers = [
    { name: 'Subject', value: String(subject) },
    { name: 'From', value: String(from) },
    { name: 'Date', value: String(dateVal || '') },
  ];
  /** @type {any[]} */
  const parts = [];
  if (parsed?.text) {
    parts.push({ mimeType: 'text/plain', body: { data: b64urlEncode(parsed.text) } });
  }
  if (parsed?.html) {
    parts.push({ mimeType: 'text/html', body: { data: b64urlEncode(parsed.html) } });
  }
  for (const att of parsed?.attachments || []) {
    const filename = String(att.filename || att.contentDisposition?.filename || 'attach');
    const mime = String(att.mimeType || att.contentType || 'application/octet-stream').toLowerCase();
    const isIcs = mime.includes('calendar') || /\.ics$/i.test(filename);
    if (!isIcs) continue;
    const buf = Buffer.isBuffer(att.content)
      ? att.content
      : Buffer.from(att.content || '');
    parts.push({
      mimeType: 'text/calendar',
      filename,
      body: {
        data: buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
      },
    });
  }
  const snippet = cleanEmailPlainText(parsed?.text || parsed?.html || '', { maxLen: 240 });
  return {
    id: String(uid),
    threadId: String(uid),
    snippet,
    payload: {
      mimeType: parts.length > 1 ? 'multipart/mixed' : (parts[0]?.mimeType || 'text/plain'),
      headers,
      parts: parts.length ? parts : undefined,
      body: parts.length === 1 ? parts[0].body : undefined,
    },
  };
}

/**
 * @param {string} email
 * @param {string} appPassword
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ maxMessages?: number }} [opts]
 */
export async function fetchGmailEventsViaImap(email, appPassword, env = process.env, opts = {}) {
  const address = normalizeGmailAddress(email);
  const envMax = Number(env.GMAIL_EVENTS_MAX_MESSAGES);
  const maxMessages = Math.min(
    Math.max(Number(opts.maxMessages) || (Number.isFinite(envMax) ? envMax : 100), 1),
    200,
  );
  const query = gmailEventsQuery(env);
  const client = createImapClient(address, appPassword);

  await client.connect();
  try {
    /** @type {ReturnType<typeof eventsFromGmailMessage>} */
    const events = [];
    /** @type {Array<{ message: any, events: any[], idPrefix: string, subject: string }>} */
    const messageEntries = [];
    const seenMessageIds = new Set();
    let scanned = 0;

    // Opportunity mail filed under the Newsletters label skips the Inbox, and
    // Gmail IMAP only searches the mailbox that is locked. Search both.
    for (const mailboxName of ['INBOX', 'Newsletters']) {
      let lock;
      try {
        lock = await client.getMailboxLock(mailboxName);
      } catch (e) {
        if (mailboxName === 'INBOX') throw e;
        console.warn(
          `[gmail-imap] could not open ${mailboxName} for ${address}:`,
          String(e?.message || e).slice(0, 180),
        );
        continue;
      }
      try {
        /** @type {number[]} */
        let uids = [];
        try {
          uids = await client.search({ gmraw: query }, { uid: true });
        } catch {
          // Fallback if X-GM-RAW unavailable
          const since = new Date(Date.now() - GMAIL_EVENTS_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
          uids = await client.search({ since }, { uid: true });
        }
        if (!Array.isArray(uids)) uids = [];
        const slice = uids.slice(-maxMessages);
        scanned += slice.length;

        for (const uid of slice) {
          try {
            const downloaded = await client.download(uid, undefined, { uid: true });
            const chunks = [];
            for await (const chunk of downloaded.content) chunks.push(chunk);
            const source = Buffer.concat(chunks);
            const parsed = await PostalMime.parse(source);
            const messageId = String(parsed?.messageId || '').trim().replace(/^<|>$/g, '').toLowerCase();
            if (messageId) {
              if (seenMessageIds.has(messageId)) continue;
              seenMessageIds.add(messageId);
            }
            // UIDs are only unique inside one mailbox.
            const shaped = toGmailMessageShape({
              uid: mailboxName === 'INBOX' ? uid : `newsletters:${uid}`,
              parsed,
              envelope: null,
            });
            const messageEvents = eventsFromGmailMessage(shaped, 'America/Los_Angeles', { mailbox: address });
            events.push(...messageEvents);
            const uidKey = mailboxName === 'INBOX' ? String(uid) : `newsletters:${uid}`;
            messageEntries.push({
              message: shaped,
              events: messageEvents,
              idPrefix: `gmail:${address}:${uidKey}`,
              subject: String(parsed?.subject || ''),
            });
          } catch (e) {
            // One poison invite (bad TZID, broken MIME) must not zero the mailbox.
            console.warn(
              `[gmail-imap] skip uid ${uid} in ${mailboxName} for ${address}:`,
              String(e?.message || e).slice(0, 180),
            );
          }
        }
      } finally {
        try {
          lock.release();
        } catch {
          /* ignore */
        }
      }
    }

    const expanded = await expandGmailMessagesWithMultipleEvents(messageEntries, env);
    events.splice(0, events.length, ...expanded.events);

    const windowDays =
      opts.windowDays
      || eventsIngestWindowDays(env, {
        scrape: opts.scrape,
        windowWeeks: opts.windowWeeks,
      });
    // When deferred, return unfiltered events so page-enrichment can supply a
    // start date BEFORE the ingest-window filter runs (see fetchGmailEventAnnouncements).
    const filtered = opts.deferWindowFilter
      ? events
      : filterEventsToIngestWindow(events, {
          pastDays: windowDays.pastDays,
          // No future horizon — keep months-out dated invites.
        });

    return {
      ok: true,
      email: address,
      via: 'imap',
      query,
      scanned,
      events: filtered,
      windowDays,
    };
  } finally {
    try {
      await client.logout();
    } catch {
      /* ignore */
    }
  }
}

/**
 * Fast shared-email list: search + envelope metadata only (no full MIME download).
 * @param {string} email
 * @param {string} appPassword
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ maxMessages?: number, query?: string, days?: number }} [opts]
 */
export async function fetchGmailMessageListViaImap(email, appPassword, env = process.env, opts = {}) {
  const address = normalizeGmailAddress(email);
  const maxMessages = Math.min(Math.max(Number(opts.maxMessages) || 40, 1), 100);
  const days = Math.min(Math.max(Number(opts.days) || 7, 1), 3650);
  const query = String(opts.query || `newer_than:${days}d`).trim();
  const client = createImapClient(address, appPassword);

  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  try {
    /** @type {number[]} */
    let uids = [];
    try {
      uids = await client.search({ gmraw: query }, { uid: true });
    } catch {
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      uids = await client.search({ since }, { uid: true });
    }
    if (!Array.isArray(uids)) uids = [];
    const slice = uids.slice(-maxMessages);

    /** @type {Array<{
     *   id: string,
     *   threadId: string,
     *   mailbox: string,
     *   subject: string,
     *   from: string,
     *   to: string,
     *   date: string,
     *   snippet: string,
     *   text: string,
     *   gmailId: string | null,
     *   rfc822MessageId: string | null,
     * }>} */
    const messages = [];
    if (!slice.length) {
      return { ok: true, email: address, via: 'imap', query, scanned: 0, messages };
    }

    for await (const msg of client.fetch(
      slice,
      {
        uid: true,
        envelope: true,
        emailId: true,
        threadId: true,
        headers: ['message-id', 'x-gm-msgid'],
      },
      { uid: true },
    )) {
      const envl = msg.envelope || {};
      const from = formatAddressList(envl.from) || '';
      const to = formatAddressList(envl.to) || '';
      const cc = formatAddressList(envl.cc) || '';
      const subject = String(envl.subject || '(no subject)');
      const date = envl.date ? new Date(envl.date).toUTCString() : '';
      const headerMsgId = (() => {
        try {
          const buf = msg.headers;
          if (!buf) return '';
          const raw = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
          const m = raw.match(/^message-id:\s*(.+)$/im);
          return m ? String(m[1] || '').trim() : '';
        } catch {
          return '';
        }
      })();
      const rfc822MessageId = String(envl.messageId || headerMsgId || '')
        .trim()
        .replace(/^<|>$/g, '') || null;
      let gmailId = null;
      // Prefer X-GM-MSGID (hex in the web UI). OBJECTID emailId is often not that value.
      const gmMsgid = (() => {
        try {
          const buf = msg.headers;
          if (!buf) return '';
          const raw = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
          const m = raw.match(/^x-gm-msgid:\s*(\d+)\s*$/im);
          return m ? String(m[1] || '').trim() : '';
        } catch {
          return '';
        }
      })();
      const idCandidate = gmMsgid || (msg.emailId != null ? String(msg.emailId).trim() : '');
      if (idCandidate && /^\d+$/.test(idCandidate)) {
        try {
          gmailId = BigInt(idCandidate).toString(16);
        } catch {
          gmailId = null;
        }
      } else if (idCandidate && /^[0-9a-f]+$/i.test(idCandidate) && !/^\d+$/.test(idCandidate)) {
        gmailId = idCandidate.toLowerCase();
      }
      let gmailThreadId = String(msg.uid);
      if (msg.threadId != null && String(msg.threadId).trim() !== '') {
        try {
          gmailThreadId = BigInt(String(msg.threadId)).toString(16);
        } catch {
          gmailThreadId = String(msg.uid);
        }
      }
      // OBJECTID emailId sometimes equals threadId — not a real message id.
      if (gmailId && gmailId === gmailThreadId) gmailId = null;
      messages.push({
        id: String(msg.uid),
        threadId: gmailThreadId,
        mailbox: address,
        subject,
        from,
        to,
        cc,
        date: String(date),
        snippet: '',
        text: '',
        gmailId,
        rfc822MessageId,
      });
    }

    return {
      ok: true,
      email: address,
      via: 'imap',
      query,
      scanned: messages.length,
      messages,
    };
  } finally {
    try {
      lock.release();
    } catch {
      /* ignore */
    }
    try {
      await client.logout();
    } catch {
      /* ignore */
    }
  }
}

/**
 * Full-body fetch for digests / relationship summary (slower).
 * @param {string} email
 * @param {string} appPassword
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ maxMessages?: number, query?: string, days?: number, uids?: number[] }} [opts]
 * @returns {Promise<{
 *   ok: boolean,
 *   email: string,
 *   via: string,
 *   query: string,
 *   scanned: number,
 *   messages: Array<{
 *     id: string,
 *     threadId: string,
 *     mailbox: string,
 *     subject: string,
 *     from: string,
 *     to: string,
 *     date: string,
 *     snippet: string,
 *     text: string,
 *   }>,
 * }>}
 */
export async function fetchGmailWeeklyMessagesViaImap(email, appPassword, env = process.env, opts = {}) {
  const address = normalizeGmailAddress(email);
  const maxMessages = Math.min(Math.max(Number(opts.maxMessages) || 40, 1), 100);
  const days = Math.min(Math.max(Number(opts.days) || 7, 1), 3650);
  const query = String(opts.query || `newer_than:${days}d`).trim();
  const client = createImapClient(address, appPassword);

  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  try {
    /** @type {number[]} */
    let uids = [];
    if (Array.isArray(opts.uids) && opts.uids.length) {
      uids = opts.uids.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0);
    } else {
      try {
        uids = await client.search({ gmraw: query }, { uid: true });
      } catch {
        const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
        uids = await client.search({ since }, { uid: true });
      }
    }
    if (!Array.isArray(uids)) uids = [];
    const slice = uids.slice(-maxMessages);

    /** @type {Array<{
     *   id: string,
     *   threadId: string,
     *   mailbox: string,
     *   subject: string,
     *   from: string,
     *   to: string,
     *   date: string,
     *   snippet: string,
     *   text: string,
     * }>} */
    const messages = [];
    for (const uid of slice) {
      /** @type {{ emailId?: string | number, threadId?: string | number } | false} */
      let meta = false;
      try {
        meta = await client.fetchOne(
          uid,
          { uid: true, emailId: true, threadId: true },
          { uid: true },
        );
      } catch {
        meta = false;
      }
      const downloaded = await client.download(uid, undefined, { uid: true });
      const chunks = [];
      for await (const chunk of downloaded.content) chunks.push(chunk);
      const source = Buffer.concat(chunks);
      const parsed = await PostalMime.parse(source);
      const shaped = toGmailMessageShape({
        uid,
        parsed,
        envelope: null,
      });
      const headers = shaped?.payload?.headers || [];
      const subject =
        headers.find((h) => String(h?.name || '').toLowerCase() === 'subject')?.value ||
        '(no subject)';
      const from =
        headers.find((h) => String(h?.name || '').toLowerCase() === 'from')?.value
        || formatAddressList(parsed?.from)
        || formatAddressList(parsed?.sender)
        || '';
      const date =
        headers.find((h) => String(h?.name || '').toLowerCase() === 'date')?.value || '';
      const rfc822MessageId = String(
        headers.find((h) => String(h?.name || '').toLowerCase() === 'message-id')?.value
          || parsed?.messageId
          || '',
      )
        .trim()
        .replace(/^<|>$/g, '') || null;
      let gmailId = null;
      const emailIdRaw = meta && meta !== false ? meta.emailId : null;
      if (emailIdRaw != null && String(emailIdRaw).trim() !== '') {
        try {
          gmailId = BigInt(String(emailIdRaw)).toString(16);
        } catch {
          gmailId = null;
        }
      }
      const thrRaw = meta && meta !== false ? meta.threadId : null;
      let gmailThreadId = String(uid);
      if (thrRaw != null && String(thrRaw).trim() !== '') {
        try {
          gmailThreadId = BigInt(String(thrRaw)).toString(16);
        } catch {
          gmailThreadId = String(uid);
        }
      }
      // OBJECTID emailId sometimes equals threadId — not a real message id.
      if (gmailId && gmailId === gmailThreadId) gmailId = null;
      const to = formatAddressList(parsed?.to) || '';
      const textMax = Math.min(Math.max(Number(opts.textMaxLen) || 2_500, 200), 20_000);
      const text = cleanEmailPlainText(parsed?.text || '', { maxLen: textMax });
      const htmlText = cleanEmailPlainText(parsed?.html || '', { maxLen: textMax });
      messages.push({
        id: String(uid),
        threadId: gmailThreadId,
        mailbox: address,
        subject: cleanEmailPlainText(subject, { maxLen: 300 }) || String(subject),
        from: String(from),
        to,
        date: String(date),
        snippet: cleanEmailPlainText(shaped.snippet || '', { maxLen: 280 }),
        text: text || htmlText || String(shaped.snippet || ''),
        gmailId,
        rfc822MessageId,
      });
    }

    return {
      ok: true,
      email: address,
      via: 'imap',
      query,
      scanned: slice.length,
      messages,
    };
  } finally {
    try {
      lock.release();
    } catch {
      /* ignore */
    }
    try {
      await client.logout();
    } catch {
      /* ignore */
    }
  }
}

/**
 * @param {string} email
 * @param {string} appPassword
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function probeGmailMailboxViaImap(email, appPassword, env = process.env) {
  const address = normalizeGmailAddress(email);
  try {
    const result = await fetchGmailEventsViaImap(address, appPassword, env, { maxMessages: 40 });
    const count = result.scanned || 0;
    return {
      ok: true,
      ingestOk: true,
      active: true,
      connected: true,
      value: `Connected (${address}) · IMAP ok`,
      output: `${count} candidate message(s) in query window`,
      ingestTest: `Pass — ${count} recent message(s) matched event query (IMAP)`,
      email: address,
      messageCount: count,
      via: 'imap',
    };
  } catch (e) {
    return {
      ok: false,
      ingestOk: false,
      active: false,
      connected: false,
      value: 'IMAP auth failed',
      output: String(e?.message || e).slice(0, 160),
      ingestTest: `Fail — ${String(e?.message || e).slice(0, 100)}`,
      email: address,
      messageCount: 0,
      via: 'imap',
    };
  }
}
