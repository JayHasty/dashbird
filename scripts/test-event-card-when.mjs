/**
 * Event card when-line: start + end on the same day, start only, end on another day.
 * Run: node scripts/test-event-card-when.mjs
 */
import assert from 'node:assert/strict';
import { formatEventCardWhen, formatEventStart } from '../public/js/lib/event-card-when.js';

const opts = { locale: 'en-US', timeZone: 'America/Los_Angeles' };
const start = '2026-12-14T19:00:00-08:00';
const sameDayEnd = '2026-12-14T21:30:00-08:00';
const nextDayEnd = '2026-12-15T09:30:00-08:00';

const startOnly = formatEventCardWhen({ start }, opts);
const direct = new Date(start).toLocaleString('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'America/Los_Angeles',
});
assert.equal(startOnly, direct);
assert.equal(startOnly, formatEventStart(start, opts));
assert.equal(startOnly, 'Mon, Dec 14, 7:00 PM');
assert.doesNotMatch(startOnly, /9:30/);

assert.equal(
  formatEventCardWhen({ start, end: null }, opts),
  startOnly,
);
assert.equal(
  formatEventCardWhen({ start, end: '' }, opts),
  startOnly,
);
assert.equal(
  formatEventCardWhen({ start, end: '2026-12-15' }, opts),
  startOnly,
  'a date-only end is not an end time',
);
assert.equal(
  formatEventCardWhen({ start, end: 'not-a-time' }, opts),
  startOnly,
);
assert.equal(
  formatEventCardWhen({ start, end: start }, opts),
  startOnly,
);
assert.equal(
  formatEventCardWhen({ start, end: '2026-12-14T18:00:00-08:00' }, opts),
  startOnly,
  'an end before the start is not shown',
);

const sameDay = formatEventCardWhen({ start, end: sameDayEnd }, opts);
assert.equal(sameDay, 'Mon, Dec 14, 7:00–9:30 PM');

assert.equal(
  formatEventCardWhen({ start, endsAt: sameDayEnd }, opts),
  sameDay,
);
assert.equal(
  formatEventCardWhen({ start, endDate: sameDayEnd }, opts),
  sameDay,
);
assert.equal(
  formatEventCardWhen({
    start,
    end: '2026-12-15',
    endsAt: sameDayEnd,
  }, opts),
  sameDay,
  'a dated endsAt wins over a date-only end',
);
assert.equal(
  formatEventCardWhen({
    start,
    end: sameDayEnd,
    endsAt: '2026-12-14T22:00:00-08:00',
  }, opts),
  sameDay,
  'a clock-time end wins over a different endsAt',
);

const otherDay = formatEventCardWhen({ start, end: nextDayEnd }, opts);
assert.equal(otherDay, `${formatEventStart(start, opts)} – ${formatEventStart(nextDayEnd, opts)}`);
assert.equal(otherDay, 'Mon, Dec 14, 7:00 PM – Tue, Dec 15, 9:30 AM');

assert.equal(
  formatEventCardWhen({
    start: '2026-12-14T10:00:00-08:00',
    end: '2026-12-14T13:00:00-08:00',
  }, opts),
  'Mon, Dec 14, 10:00 AM–1:00 PM',
);

console.log('event card when');
console.log('  start only:     ', startOnly);
console.log('  same day:       ', sameDay);
console.log('  other day:      ', otherDay);
console.log('ok');
