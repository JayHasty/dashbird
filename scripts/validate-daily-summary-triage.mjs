/**
 * Offline validation for Daily Summary LLM intent triage (heuristics + gating).
 * Run: node scripts/validate-daily-summary-triage.mjs
 */
import assert from 'node:assert/strict';
import {
  TRIAGE_FYI_IMPORTANCE_MIN,
  buildTriageSystemPrompt,
  buildTriageUserPrompt,
  classifyGmailDailySummaryMessages,
  filterMessagesForDigest,
  heuristicSynthParsed,
  heuristicTriageMessage,
  mapTriageParsedToById,
  messageShouldEnterDigest,
  normalizeTriageCategory,
  settledNoiseTriage,
  triageMessageKey,
} from '../src/lib/gmail-daily-summary-triage.js';
import { anthropicModel } from '../src/lib/anthropic-chat.js';
import {
  gmailWeeklySummaryDays,
  gmailWeeklySummaryQuery,
} from '../src/lib/gmail-weekly-summary-fetch.js';
import { shouldExcludeDailySummaryItem } from '../src/lib/gmail-weekly-summary-store.js';

const fixtures = [
  {
    id: '1',
    mailbox: 'intake@example.com',
    subject: 'Action required: sign the NDA',
    from: 'Legal <legal@acme.com>',
    text: 'Please review and sign the NDA by Friday. Action required.',
    expectCategory: 'action',
    expectKeep: true,
  },
  {
    id: '2',
    mailbox: 'intake@example.com',
    subject: 'Your package has shipped',
    from: 'Amazon <ship@amazon.com>',
    text: 'Tracking number 1Z999. Out for delivery tomorrow.',
    expectCategory: 'noise',
    expectKeep: false,
  },
  {
    id: '3',
    mailbox: 'intake@example.com',
    subject: "You're invited: Saturday pool party",
    from: 'Bonobo <info@bonobonetwork.com>',
    text: "You're invited! RSVP for the party Saturday. Add to calendar.",
    expectCategory: 'event',
    expectKeep: false,
  },
  {
    id: '4',
    mailbox: 'intake@example.com',
    subject: 'Your verification code is 482913',
    from: 'Security <noreply@example.com>',
    text: 'Use this one-time passcode to sign in. Do not share your OTP.',
    expectCategory: 'noise',
    expectKeep: false,
  },
  {
    id: '5',
    mailbox: 'intake@example.com',
    subject: 'Can we meet Thursday?',
    from: 'Sam <sam@partner.org>',
    text: 'When works for a 30 min Zoom? Calendly link inside — propose a time.',
    expectCategory: 'scheduling',
    expectKeep: true,
  },
  {
    id: '6',
    mailbox: 'intake@example.com',
    subject: 'Invoice #441 due',
    from: 'Billing <billing@vendor.com>',
    text: 'Payment due May 1. Invoice attached. ACH details below.',
    expectCategory: 'money_docs',
    expectKeep: true,
  },
  {
    id: '7',
    mailbox: 'intake@example.com',
    subject: 'Please reply about the lease',
    from: 'Office <manager@westernp.com>',
    text: 'Action required: confirm the unit by Friday.',
    expectCategory: 'noise',
    expectKeep: false,
  },
];

assert.equal(normalizeTriageCategory('money'), 'money_docs');
assert.equal(normalizeTriageCategory('EVENT'), 'event');

for (const fx of fixtures) {
  const h = heuristicTriageMessage(fx);
  assert.equal(
    h.category,
    fx.expectCategory,
    `${fx.id} category: got ${h.category}, want ${fx.expectCategory}`,
  );
  assert.equal(
    messageShouldEnterDigest(h),
    fx.expectKeep,
    `${fx.id} keep: got ${messageShouldEnterDigest(h)}, want ${fx.expectKeep}`,
  );
}

// FYI threshold
assert.equal(messageShouldEnterDigest({ category: 'fyi', importance: 0.69 }), false);
assert.equal(
  messageShouldEnterDigest({ category: 'fyi', importance: TRIAGE_FYI_IMPORTANCE_MIN }),
  true,
);

const prompt = buildTriageSystemPrompt('## Show these (important)\n- deadlines Jay owns\n', [
  { vibe: 'up', text: 'insurance paperwork follow-ups' },
  { vibe: 'down', text: 'newsletter digests', company: 'Substack' },
]);
assert.match(prompt, /prefer more/i);
assert.match(prompt, /prefer less/i);
assert.match(prompt, /insurance paperwork/);

const userPrompt = buildTriageUserPrompt(fixtures);
assert.match(userPrompt, /intake@example\.com:1/);
assert.match(userPrompt, /Action required: sign the NDA/);

const mapped = mapTriageParsedToById(
  {
    messages: [
      { id: 'intake@example.com:1', category: 'action', importance: 0.9, why: 'nda' },
      { id: 'intake@example.com:3', category: 'event', importance: 0.2, why: 'party' },
    ],
  },
  fixtures,
);
assert.equal(mapped.get('intake@example.com:1')?.category, 'action');
assert.equal(mapped.get('intake@example.com:3')?.category, 'event');
// Heuristic fill for unclassified rows
assert.ok(mapped.get('intake@example.com:2'));

const byId = new Map(
  fixtures.map((fx) => [triageMessageKey(fx), heuristicTriageMessage(fx)]),
);
const kept = filterMessagesForDigest(fixtures, byId);
assert.equal(kept.length, 3);
assert.deepEqual(
  kept.map((m) => m.id).sort(),
  ['1', '5', '6'],
);

// Heuristic-only classify path (no model call)
const classified = await classifyGmailDailySummaryMessages(fixtures, {
  heuristicOnly: true,
  guideMarkdown: '',
});
assert.equal(classified.via, 'heuristic');
assert.equal(classified.kept.length, 3);
assert.equal(classified.dropped.length, 4);

// Missing OpenRouter key stays heuristic even if the caller asked for the model.
const noKey = await classifyGmailDailySummaryMessages(fixtures, {
  heuristicOnly: false,
  guideMarkdown: '',
  env: {},
});
assert.equal(noKey.via, 'heuristic');
assert.equal(noKey.model, null);
assert.equal(noKey.ok, true);

// Authoritative backstop still drops event-shaped synth items even if triage misfires
const eventItem = {
  title: 'RSVP for Saturday party',
  company: 'Bonobo',
  detail: 'Bonobo: you are invited to the pool party',
  sources: [{ subject: "You're invited", from: 'info@bonobonetwork.com' }],
};
assert.equal(shouldExcludeDailySummaryItem(eventItem, ''), 'event');

const otpItem = {
  title: 'Enter verification code',
  company: 'Example',
  detail: 'Example: your OTP is ready',
  sources: [{ subject: 'Verification code', from: 'noreply@example.com' }],
};
assert.equal(shouldExcludeDailySummaryItem(otpItem, ''), 'verification');

const heuristicParsed = heuristicSynthParsed(
  kept,
  new Map(fixtures.map((fx) => [triageMessageKey(fx), heuristicTriageMessage(fx)])),
);
assert.equal(heuristicParsed.items.length, 3);
assert.equal(heuristicParsed.items[0].sourceRefs[0].mailbox, 'intake@example.com');
assert.match(String(heuristicParsed.summaryText), /without an LLM/i);

const transfer = heuristicTriageMessage({
  subject: 'Your transfer request is processing',
  from: 'PayPal <service@paypal.com>',
  text: "Your transfer request is processing /** * SupremeLL Fonts */ @font-face { font-family: SupremeLL }",
});
assert.equal(transfer.category, 'noise');
assert.equal(messageShouldEnterDigest(transfer), false);

const addedEmail = heuristicTriageMessage({
  subject: 'You&#x27;ve added a new email address to your PayPal account',
  from: 'PayPal <service@paypal.com>',
  text: 'You&#x27;ve added a new email address to your PayPal account.',
});
assert.equal(addedEmail.category, 'noise');
assert.equal(messageShouldEnterDigest(addedEmail), false);

const cssDetail = heuristicSynthParsed(
  [{
    id: '9',
    mailbox: 'julia@example.com',
    subject: 'Flight delayed: AS1794 to San Jose',
    from: 'Alaska <alaska@example.com>',
    text: 'Flight delayed: AS1794. .links-black a { color: #1a1a1a !important; text-decoration: none !important; } Your flight to San Jose is delayed.',
  }],
  new Map(),
);
assert.match(cssDetail.items[0].detail, /delayed/i);
assert.doesNotMatch(cssDetail.items[0].detail, /font-family|!important|\{/);

assert.ok(settledNoiseTriage(fixtures[1]), 'shipping is settled without a model');
assert.equal(settledNoiseTriage(fixtures[0]), null, 'an ask still goes to the model');
assert.equal(
  settledNoiseTriage({
    subject: 'When you have a minute',
    from: 'Sam <sam@partner.org>',
    text: 'Could you look at the draft lease when you get a chance?',
  }),
  null,
);

const onlyNoise = await classifyGmailDailySummaryMessages([fixtures[1], fixtures[3]], {
  heuristicOnly: false,
  env: { ANTHROPIC_API_KEY: 'present-but-must-not-be-called' },
});
assert.equal(onlyNoise.modelMessageCount, 0);
assert.equal(onlyNoise.needsModelSynth, false);
assert.equal(onlyNoise.fresh.length, 2);

const prior = new Map([
  ['intake@example.com:1', { category: 'fyi', importance: 0.2, why: 'cached soft note' }],
]);
const cached = await classifyGmailDailySummaryMessages(fixtures, {
  heuristicOnly: true,
  priorById: prior,
  env: {},
});
assert.equal(cached.fromCache, 1);
assert.equal(cached.byId.get('intake@example.com:1')?.why, 'cached soft note');
assert.equal(cached.modelMessageCount, 0);
assert.equal(cached.fresh.some((row) => row.key.endsWith(':1')), false);
assert.ok(cached.fresh.some((row) => row.key.endsWith(':2') && row.category === 'noise'));

assert.equal(gmailWeeklySummaryDays({}), 2);
assert.match(gmailWeeklySummaryQuery({}), /newer_than:2d/);
assert.match(gmailWeeklySummaryQuery({}), /-category:promotions/);
assert.match(gmailWeeklySummaryQuery({}), /-category:social/);
assert.equal(anthropicModel({}), 'claude-haiku-5-5');

console.log('validate-daily-summary-triage: ok');
console.log(
  `  kept=${classified.kept.map((m) => m.subject).join(' | ')}`,
);
