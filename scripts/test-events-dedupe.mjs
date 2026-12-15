import assert from 'node:assert/strict';
import {
  canonicalEventUrlKey,
  dedupeEventsByNameAndDate,
} from '../src/lib/events-finder-store.js';

const tz = 'America/Los_Angeles';
const day = '2026-06-14T20:00:00-07:00';
const laterThatNight = '2026-06-14T22:00:00-07:00';
const nextDay = '2026-06-15T20:00:00-07:00';

/**
 * @param {object[]} events
 */
function dedupe(events) {
  return dedupeEventsByNameAndDate(events, { timeZone: tz });
}

const rich = {
  id: 'luma-harbor',
  title: 'Harbor Lights',
  start: day,
  source: 'luma',
  url: 'https://luma.com/harbor',
  city: 'Oakland',
  venue: 'The Chapel',
  description: 'Full lineup and door time',
  imageUrl: 'https://images.example/harbor.jpg',
  lat: 37.76,
  lon: -122.42,
};

const thinOtherSource = {
  id: 'eb-harbor',
  title: 'Harbor Lights',
  start: laterThatNight,
  source: 'eventbrite',
  url: 'https://www.eventbrite.com/e/harbor-lights-tickets-100?aff=eb',
  venue: 'The Chapel',
  city: 'Oakland',
};

const sameDay = dedupe([thinOtherSource, rich]);
assert.equal(sameDay.events.length, 1, 'same name, same day, different sources');
assert.equal(sameDay.events[0].id, 'luma-harbor');
assert.ok(sameDay.events[0].duplicateIds.includes('eb-harbor'));

const nextNight = {
  id: 'luma-harbor-next',
  title: 'Harbor Lights',
  start: nextDay,
  source: 'luma',
  url: 'https://luma.com/harbor-next',
  city: 'Oakland',
  venue: 'The Chapel',
};
const twoNights = dedupe([rich, nextNight]);
assert.equal(twoNights.events.length, 2, 'same name, different days, same venue');
assert.deepEqual(
  twoNights.events.map((event) => event.id).sort(),
  ['luma-harbor', 'luma-harbor-next'],
);

const decorated = {
  id: 'gmail-harbor',
  title: 'Harbor Lights · Luma',
  start: laterThatNight,
  source: 'gmail',
  url: 'https://www.luma.com/harbor?isk=abc123&utm_source=newsletter',
};
const sameUrl = dedupe([decorated, rich]);
assert.equal(sameUrl.events.length, 1, 'same canonical URL, decorated title');
assert.equal(sameUrl.events[0].id, 'luma-harbor');
assert.equal(sameUrl.events[0].title, 'Harbor Lights');
assert.ok(sameUrl.events[0].duplicateIds.includes('gmail-harbor'));
assert.equal(
  canonicalEventUrlKey(decorated.url),
  canonicalEventUrlKey(rich.url),
);

const rock = {
  id: 'rock',
  title: 'Rock Night',
  start: day,
  source: 'luma',
  url: 'https://luma.com/rock',
  venue: 'The Chapel',
  city: 'Oakland',
};
const jazz = {
  id: 'jazz',
  title: 'Jazz Night',
  start: day,
  source: 'luma',
  url: 'https://luma.com/jazz',
  venue: 'The Chapel',
  city: 'Oakland',
};
const sharedRoom = dedupe([jazz, rock]);
assert.equal(sharedRoom.events.length, 1, 'same time and place, different titles');
assert.equal(sharedRoom.removedSameSlot, 1);
assert.ok(
  sharedRoom.events[0].duplicateIds.includes('rock')
  || sharedRoom.events[0].duplicateIds.includes('jazz'),
);

const jazzLater = { ...jazz, id: 'jazz-late', start: laterThatNight };
const differentTimes = dedupe([jazzLater, rock]);
assert.equal(differentTimes.events.length, 2, 'same venue, different times');

const otherRoom = {
  id: 'rock-fox',
  title: 'Rock Night Across Town',
  start: day,
  source: 'meetup',
  url: 'https://meetup.com/rock-fox',
  venue: 'Fox Theater',
  city: 'Oakland',
  lat: 37.81,
  lon: -122.27,
};
const differentPlaces = dedupe([rock, otherRoom]);
assert.equal(differentPlaces.events.length, 2, 'same time, different places');

const mesaA = {
  id: 'eb-hella',
  title: 'HellaSecret Comedy & Cocktail Night',
  start: day,
  source: 'eventbrite',
  url: 'https://www.eventbrite.com/e/hellasecret-1',
  venue: 'Mesa Maguey',
  city: 'Oakland',
  lat: 37.82813,
  lon: -122.25665,
  description: 'Speakeasy comedy at the Oaxacan bar',
  imageUrl: 'https://images.example/hella.jpg',
};
const mesaB = {
  id: 'fc-mole',
  title: 'Oakland Mezcal and Mole Comedy Night',
  start: day,
  source: 'eventbrite',
  url: 'https://www.eventbrite.com/e/mezcal-mole',
  venue: 'Mesa Maguey',
  city: 'Oakland',
  lat: 37.8282,
  lon: -122.2567,
};
const mesaC = {
  id: 'fb-town',
  title: 'Town Biz Comedy Night',
  start: day,
  source: 'facebook',
  url: 'https://www.facebook.com/events/town-biz',
  venue: '4031 Broadway',
  city: 'Oakland',
  lat: 37.8284,
  lon: -122.2565,
};
const oneShow = dedupe([mesaB, mesaC, mesaA]);
assert.equal(oneShow.events.length, 1, 'one show posted on several platforms');
assert.equal(oneShow.events[0].id, 'eb-hella');
assert.equal(oneShow.removedSameSlot, 2);

const secretA = {
  id: 'secret-a',
  title: 'Desi Comedy Night',
  start: day,
  source: 'eventbrite',
  url: 'https://www.eventbrite.com/e/desi',
  venue: 'Secret Location (IGNORE MAP)',
  lat: 37.77637,
  lon: -122.41829,
};
const secretB = {
  id: 'secret-b',
  title: 'Crazy Funny Asians',
  start: day,
  source: 'eventbrite',
  url: 'https://www.eventbrite.com/e/asians',
  venue: 'Secret Location (IGNORE MAP)',
  lat: 37.77637,
  lon: -122.41829,
};
const secrets = dedupe([secretA, secretB]);
assert.equal(secrets.events.length, 2, 'placeholder pin is not a place');

const jamMorning = {
  id: 'jam-am',
  title: 'Game Jam Week: Day 1, morning: Spec the game',
  start: day,
  source: 'multiverse',
  url: 'https://themultiverse.school/classroom/301',
  venue: 'Online — Multiverse School',
};
const jamAfternoon = {
  id: 'jam-pm',
  title: 'Game Jam Week: Day 1, afternoon: The core loop',
  start: laterThatNight,
  source: 'multiverse',
  url: 'https://themultiverse.school/classroom/301',
  venue: 'Online — Multiverse School',
};
const sharedClassUrl = dedupe([jamMorning, jamAfternoon]);
assert.equal(sharedClassUrl.events.length, 2, 'same URL, different sessions');
assert.equal(canonicalEventUrlKey('https://en.fuckupnights.com/events'), null);

const withTickets = {
  id: 'fb-tickets',
  title: 'The Rock Room: 80s Metal - San Francisco - Tickets',
  start: laterThatNight,
  source: 'facebook',
  url: 'https://www.facebook.com/events/109',
};
const rockRoom = {
  id: 'fb-rock',
  title: 'The Rock Room: 80s Metal | San Francisco',
  start: day,
  source: 'facebook',
  url: 'https://facebook.com/events/170/',
  description: 'Longer bill',
  imageUrl: 'https://images.example/rock.jpg',
  city: 'San Francisco',
  venue: 'The Rock Room',
};
const rockDedupe = dedupe([withTickets, rockRoom]);
assert.equal(rockDedupe.events.length, 1, 'ticket suffix is a title decoration');
assert.equal(rockDedupe.events[0].id, 'fb-rock');

const earlyFloor = {
  id: 'floor-5',
  title: 'Floor block social 5pm',
  start: day,
  source: 'luma',
  url: 'https://luma.com/floor-5',
  description: 'Earlier listing',
};
const lateFloor = {
  id: 'floor-7',
  title: 'Floor block social 7pm',
  start: laterThatNight,
  source: 'luma',
  url: 'https://luma.com/floor-7',
};
const floorDedupe = dedupe([lateFloor, earlyFloor]);
assert.equal(floorDedupe.events.length, 1, 'clock time in the title is not a different event');
assert.equal(floorDedupe.events[0].id, 'floor-5');

console.log('test-events-dedupe: ok');
