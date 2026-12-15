/**
 * Announcement / publish dates must not become the First Thursday.
 * Run: node scripts/validate-first-thursdays-parse.mjs
 */
import assert from 'node:assert/strict';
import {
  eventsFromMcdTribePayload,
  isFirstWeekdayYmd,
  nextFirstWeekdayYmd,
  parseArtMurmurFirstFridayHtml,
  parseMcdFirstThursdaysHtml,
  parseOaklandFirstFridaysHtml,
  resolveSeriesYmd,
} from '../src/lib/events-finder-first-thursdays.js';

const NOW = Date.parse('2026-12-14T18:00:00.000Z');
const TZ = 'America/Los_Angeles';
const opts = { now: NOW, timeZone: TZ };

assert.equal(nextFirstWeekdayYmd(4, NOW, TZ), '2027-01-07');
assert.equal(nextFirstWeekdayYmd(5, NOW, TZ), '2027-01-01');
assert.equal(isFirstWeekdayYmd('2026-12-03', 4), true);
assert.equal(isFirstWeekdayYmd('2026-12-20', 4), false);
assert.equal(isFirstWeekdayYmd('2026-12-17', 4), false);
assert.equal(resolveSeriesYmd(1, 7, null, '2026-12-14'), '2027-01-07');
assert.equal(resolveSeriesYmd(12, 3, null, '2026-12-14'), '2026-12-03');
assert.equal(resolveSeriesYmd(12, 20, null, '2026-12-14'), '2026-12-20');

// Future publish date is not the event. Next first Thursday is computed.
const announcementOnly = `
<html><body>
<p>Posted December 20, 2026</p>
<meta property="article:published_time" content="2026-12-20T16:00:00-08:00" />
<h2>Free First Thursdays</h2>
<p>Admission is free for all visitors on the first Thursday of every month.</p>
<p>Thursday–Sunday: 12:00–5:00 PM</p>
<p>Workshop December 16 @ 5:00 PM</p>
</body></html>
`;
const fromAnnouncement = parseMcdFirstThursdaysHtml(announcementOnly, opts);
assert.equal(fromAnnouncement.events.length, 2);
assert.equal(fromAnnouncement.events[0].raw.date, '2027-01-07');
assert.equal(fromAnnouncement.events[0].raw.dateSource, 'next_first_weekday');
assert.equal(fromAnnouncement.events[0].start, '2027-01-07T20:00:00.000Z');
assert.equal(fromAnnouncement.events[0].end, '2027-01-08T01:00:00.000Z');
assert.equal(fromAnnouncement.events[0].city, 'San Francisco');
assert.equal(fromAnnouncement.events[0].source, 'firstthursdays');
assert.equal(fromAnnouncement.events[0].price, 0);
assert.ok(fromAnnouncement.ignoredAnnouncementDates.includes('2026-12-20'));
assert.ok(!fromAnnouncement.events.some((ev) => ev.raw.date === '2026-12-20'));
assert.ok(!fromAnnouncement.events.some((ev) => ev.raw.date === '2026-12-16'));
assert.equal(fromAnnouncement.events[1].raw.date, '2027-02-04');
assert.equal(fromAnnouncement.events[1].raw.dateSource, 'next_first_weekday');

// A publish stamp that lands on a previous first Thursday is still not the next night.
const postedOnFirstThursday = `
<html><body>
<time class="entry-date published" datetime="2026-12-03T15:00:00-08:00">December 3, 2026</time>
<p>Posted December 3, 2026. Free First Thursdays continue.</p>
<p>Admission is free on the first Thursday of every month.</p>
<p>Thursday–Sunday: 12:00–5:00 PM</p>
</body></html>
`;
const fromPostedThursday = parseMcdFirstThursdaysHtml(postedOnFirstThursday, opts);
assert.equal(fromPostedThursday.events[0].raw.date, '2027-01-07');
assert.ok(fromPostedThursday.ignoredAnnouncementDates.includes('2026-12-03'));
assert.equal(fromPostedThursday.events[0].raw.dateSource, 'next_first_weekday');

// Visible schedule wins over a stale JSON-LD occurrence and over datePublished.
const explicitSchedule = `
<html><body>
<script type="application/ld+json">
[{"@context":"https://schema.org","@type":"Event","name":"Free First Thursdays","startDate":"2026-12-03T12:00:00-08:00","endDate":"2026-12-03T17:00:00-08:00"},
 {"@type":"ImageObject","datePublished":"2026-11-04T19:23:39+00:00"}]
</script>
<p>Posted December 20, 2026</p>
<p>Mobile MakeArt December 17 @ 12:00 PM – 2:00 PM</p>
<h2 class="ecs-event-title"><a href="https://sfmcd.org/event-listing/free-first-thursdays-objects-usa-3/">Free First Thursdays</a></h2>
<div class="ecs-date">January 7 @ 12:00 PM – 5:00 PM</div>
<p>Admission is free on the first Thursday of every month.</p>
</body></html>
`;
const fromExplicit = parseMcdFirstThursdaysHtml(explicitSchedule, opts);
assert.equal(fromExplicit.events[0].raw.date, '2027-01-07');
assert.equal(fromExplicit.events[0].raw.dateSource, 'explicit');
assert.equal(fromExplicit.events[0].start, '2027-01-07T20:00:00.000Z');
assert.equal(fromExplicit.events[0].end, '2027-01-08T01:00:00.000Z');
assert.equal(
  fromExplicit.events[0].url,
  'https://sfmcd.org/event-listing/free-first-thursdays-objects-usa-3/',
);
assert.ok(fromExplicit.staleScheduleDates.includes('2026-12-03'));
assert.ok(fromExplicit.ignoredAnnouncementDates.includes('2026-11-04'));
assert.ok(fromExplicit.ignoredAnnouncementDates.includes('2026-12-20'));
assert.equal(fromExplicit.events[1].raw.date, '2027-02-04');
assert.equal(fromExplicit.events[1].start, '2027-02-04T20:00:00.000Z');
assert.equal(fromExplicit.events[1].url, 'https://sfmcd.org/events/');

// September closure skips that month's first Thursday.
const septemberClosed = `
<html><body>
<p>Posted August 1, 2026</p>
<h2>Free First Thursdays</h2>
<p>Admission is free on the first Thursday of every month.</p>
<p>Thursday–Sunday: 12:00–5:00 PM</p>
<p>There won't be a Free First Thursday in September as the museum will be closed for exhibition install.</p>
</body></html>
`;
const fromSeptember = parseMcdFirstThursdaysHtml(septemberClosed, {
  now: Date.parse('2026-08-20T18:00:00.000Z'),
  timeZone: TZ,
});
assert.equal(fromSeptember.events[0].raw.date, '2026-10-01');
assert.ok(!fromSeptember.events.some((ev) => ev.raw.date.startsWith('2026-09')));
assert.equal(fromSeptember.events[0].start, '2026-10-01T19:00:00.000Z');

// Oakland street festival stays undated while the site says TBD.
const oaklandTbd = `
<html><body>
<p>Posted December 20, 2026</p>
<strong>NEXT FIRST FRIDAY EVENT: TBD</strong>
<p>When: TBD</p>
<p>Held on the first Friday of every month along Telegraph Avenue.</p>
<p>IMPORTANT ANNOUNCEMENT: NOVEMBER OAKLAND FIRST FRIDAYS CANCELLED</p>
</body></html>
`;
const oak = parseOaklandFirstFridaysHtml(oaklandTbd, opts);
assert.equal(oak.status, 'tbd');
assert.equal(oak.events.length, 0);
assert.ok(oak.ignoredAnnouncementDates.includes('2026-12-20'));

// Art Murmur calls it First Friday and keeps galleries open. Posted date is not the night.
const artMurmur = `
<html><body>
<p>Posted December 20, 2026</p>
<h1>First Friday</h1>
<p>Oakland's galleries ALWAYS remain open for First Friday events and exhibitions.</p>
<p>The street festival may be cancelled; the galleries stay open.</p>
</body></html>
`;
const murmur = parseArtMurmurFirstFridayHtml(artMurmur, opts);
assert.equal(murmur.events[0].raw.date, '2027-01-01');
assert.equal(murmur.events[0].raw.dateSource, 'next_first_weekday');
assert.equal(murmur.events[0].city, 'Oakland');
assert.equal(murmur.events[0].title, 'Oakland Art Murmur First Friday');
assert.equal(murmur.events[0].start, '2027-01-02T01:00:00.000Z');
assert.equal(murmur.events[0].url, 'https://oaklandartmurmur.org/first-friday/');
assert.ok(murmur.ignoredAnnouncementDates.includes('2026-12-20'));
assert.equal(murmur.events[1].raw.date, '2027-02-05');
assert.match(murmur.events[0].description, /New Year/);

const linkedStreetFestival = `
<html><body>
<a href="https://www.oaklandfirstfridays.org/">Oakland First Fridays</a>
<h1>First Friday</h1>
<p>Galleries ALWAYS remain open for First Friday events.</p>
</body></html>
`;
const linked = parseArtMurmurFirstFridayHtml(linkedStreetFestival, opts);
assert.equal(linked.events[0].url, 'https://oaklandartmurmur.org/first-friday/');
assert.equal(linked.events[0].title, 'Oakland Art Murmur First Friday');

const tribe = eventsFromMcdTribePayload({
  events: [
    {
      title: 'Free First Thursdays',
      start_date: '2026-12-03 12:00:00',
      end_date: '2026-12-03 17:00:00',
      url: 'https://sfmcd.org/event-listing/free-first-thursdays-objects-usa-2/',
      venue: { venue: 'Museum of Craft and Design', address: '2569 3rd St', city: 'San Francisco' },
    },
    {
      title: 'Free First Thursdays',
      start_date: '2026-12-16 17:00:00',
      end_date: '2026-12-16 20:00:00',
      url: 'https://sfmcd.org/event-listing/not-a-first-thursday/',
    },
    {
      title: 'Free First Thursdays',
      start_date: '2027-01-07 12:00:00',
      end_date: '2027-01-07 17:00:00',
      url: 'https://sfmcd.org/event-listing/free-first-thursdays-objects-usa-3/',
      venue: { venue: 'Museum of Craft and Design', address: '2569 3rd St', city: 'San Francisco' },
    },
    {
      title: 'Haebaragi Workshop',
      start_date: '2026-12-16 17:00:00',
      url: 'https://sfmcd.org/event-listing/jun-yang-workshop/',
    },
  ],
}, opts);
assert.equal(tribe.length, 1);
assert.equal(tribe[0].raw.date, '2027-01-07');
assert.equal(tribe[0].start, '2027-01-07T20:00:00.000Z');
assert.equal(tribe[0].end, '2027-01-08T01:00:00.000Z');
assert.equal(tribe[0].city, 'San Francisco');

console.log('validate-first-thursdays-parse: ok');
