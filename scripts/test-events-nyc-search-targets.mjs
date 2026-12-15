/**
 * NYC event search runs only for an explicit New York preview/away stay.
 * A Bay Area home zip (94608 / Oakland) must not include NYC targets,
 * even when an NY away profile is saved on the location record.
 */
import assert from 'node:assert/strict';
import {
  eventbriteListingSlug,
  eventPassesFeedFilters,
  eventClearlyNewYork,
  facebookSearchPlace,
  noteNewYorkEventUrl,
  omitNewYorkSearchPhrase,
  selectEventsSearchTargets,
} from '../src/lib/events-finder-geo.js';

const nyProfile = {
  id: 'nyc-climate-week',
  label: 'New York, NY',
  zip: '10001',
  events: {
    filterCities: ['New York', 'Brooklyn', 'Queens', 'Manhattan', 'Jersey City'],
    facebookLocation: 'New York',
    partifulRegion: 'nyc',
    maxMiles: 25,
  },
};

const bayHome = selectEventsSearchTargets({
  mode: 'home',
  zip: '94608',
  city: 'Oakland',
  stateAbbrev: 'CA',
  place: 'Oakland, CA',
  label: 'Oakland, CA · 94608',
  awayProfile: nyProfile,
  // Saved NY filters must not leak into home search.
  events: nyProfile.events,
});

assert.equal(bayHome.nycSearch, false);
assert.equal(bayHome.includeNycMeetupPins, false);
assert.equal(bayHome.webpageSeedProfileId, null);
assert.equal(bayHome.facebookPlace, null);
assert.equal(bayHome.partifulRegion, null);
assert.equal(bayHome.bayArea, true);
assert.ok(bayHome.eventbriteSlugs.includes('ca--oakland'));
assert.ok(bayHome.eventbriteSlugs.includes('ca--san-francisco'));
assert.ok(
  bayHome.eventbriteSlugs.every((slug) => !slug.startsWith('ny--')),
  `home slugs included NY: ${bayHome.eventbriteSlugs.join(',')}`,
);

const poisoned = eventbriteListingSlug({
  nycSearch: false,
  city: 'Oakland',
  stateAbbrev: 'CA',
  place: 'Oakland, CA',
  locationSlugs: ['ny--new-york', 'ny--brooklyn', 'ca--oakland'],
});
assert.equal(poisoned, 'ca--oakland');
assert.equal(
  eventbriteListingSlug({
    nycSearch: false,
    city: 'Oakland',
    stateAbbrev: 'CA',
    locationSlugs: ['ny--new-york'],
  }),
  'ca--oakland',
);

assert.equal(
  facebookSearchPlace({
    nycSearch: false,
    facebookLocation: 'New York',
    city: 'Oakland',
    stateAbbrev: 'CA',
    place: 'Oakland, CA',
  }),
  'Oakland',
);

assert.equal(omitNewYorkSearchPhrase('hackathon New York'), 'hackathon');
assert.equal(omitNewYorkSearchPhrase('comedy Oakland'), 'comedy Oakland');
assert.equal(omitNewYorkSearchPhrase('climate Brooklyn'), 'climate');
assert.equal(omitNewYorkSearchPhrase('New York'), '');
const bayQuery = `${omitNewYorkSearchPhrase('hackathon New York')} Oakland`.trim();
assert.equal(bayQuery, 'hackathon Oakland');
assert.doesNotMatch(bayQuery, /new york|nyc|brooklyn/i);

const nyStay = {
  mode: 'preview',
  zip: '10001',
  city: 'New York',
  stateAbbrev: 'NY',
  stateName: 'New York',
  place: 'New York, NY',
  label: 'New York, NY',
  awayProfile: nyProfile,
  events: nyProfile.events,
};
const nyPreview = selectEventsSearchTargets(nyStay);
const nyAway = selectEventsSearchTargets({ ...nyStay, mode: 'away' });

for (const targets of [nyPreview, nyAway]) {
  assert.equal(targets.nycSearch, true);
  assert.equal(targets.includeNycMeetupPins, true);
  assert.equal(targets.webpageSeedProfileId, 'nyc-climate-week');
  assert.equal(targets.facebookPlace, 'New York');
  assert.equal(targets.partifulRegion, 'nyc');
  assert.ok(targets.eventbriteSlugs.includes('ny--new-york'));
  assert.ok(targets.eventbriteSlugs.includes('ny--brooklyn'));
  assert.ok(targets.eventbriteSlugs.includes('ny--manhattan'));
  assert.ok(targets.eventbriteSlugs.includes('nj--jersey-city'));
  assert.ok(targets.eventbriteSlugs.every((slug) => !slug.startsWith('ca--')));
}

assert.equal(
  eventbriteListingSlug({
    nycSearch: true,
    city: 'New York',
    stateAbbrev: 'NY',
    locationSlugs: nyPreview.eventbriteSlugs,
  }),
  'ny--new-york',
);
assert.equal(
  facebookSearchPlace({
    nycSearch: true,
    facebookLocation: 'New York',
    city: 'New York',
    stateAbbrev: 'NY',
  }),
  'New York',
);

const chicago = selectEventsSearchTargets({
  mode: 'away',
  city: 'Chicago',
  stateAbbrev: 'IL',
  place: 'Chicago, IL',
  awayProfile: { id: 'nyc-climate-week' },
  events: {
    filterCities: ['Chicago'],
    facebookLocation: 'New York',
    partifulRegion: 'nyc',
  },
});
assert.equal(chicago.nycSearch, false);
assert.equal(chicago.includeNycMeetupPins, false);
assert.equal(chicago.webpageSeedProfileId, null);
assert.equal(chicago.partifulRegion, null);
assert.equal(chicago.facebookPlace, 'Chicago');
assert.ok(chicago.eventbriteSlugs.includes('il--chicago'));
assert.ok(chicago.eventbriteSlugs.every((slug) => !slug.startsWith('ny--')));

const climateWeek = {
  title: 'Celebrate Jigar Shah at Climate Week NYC',
  city: null,
  start: '2026-09-22T18:00:00.000Z',
};
const bayFeed = eventPassesFeedFilters(
  climateWeek,
  { cities: ['Oakland', 'San Francisco', 'Berkeley', 'Unknown'], maxMiles: 15, attendance: 'any' },
  {
    lat: 37.8044,
    lon: -122.2712,
    homeCities: ['San Francisco', 'Oakland', 'Emeryville', 'Berkeley', 'Alameda'],
    city: 'Oakland',
    place: 'Oakland, CA',
  },
);
assert.equal(bayFeed.ok, false);

const nyFeed = eventPassesFeedFilters(
  { ...climateWeek, city: 'New York', lat: 40.75, lon: -73.99 },
  { maxMiles: 25, attendance: 'any' },
  {
    lat: 40.75,
    lon: -73.99,
    homeCities: ['New York', 'Brooklyn', 'Manhattan'],
    city: 'New York',
    place: 'New York, NY',
    stateAbbrev: 'NY',
  },
);
assert.equal(nyFeed.ok, true);

const chess = eventPassesFeedFilters(
  { title: 'No Kings! No Queens! Chess Club', city: 'Oakland', lat: 37.8, lon: -122.27, start: '2026-12-20T02:00:00.000Z' },
  { cities: ['Oakland', 'San Francisco', 'Unknown'], maxMiles: 15, attendance: 'any' },
  {
    lat: 37.8044,
    lon: -122.2712,
    homeCities: ['Oakland', 'San Francisco'],
    city: 'Oakland',
    place: 'Oakland, CA',
    stateAbbrev: 'CA',
  },
);
assert.equal(chess.ok, true);

const hmuUrl = 'https://www.eventbrite.com/e/hmu-academy-domme-school-tickets-2005168262250';
assert.equal(eventClearlyNewYork({ title: 'HMU Academy: Domme School', url: hmuUrl }), false);
noteNewYorkEventUrl(hmuUrl);
assert.equal(eventClearlyNewYork({ title: 'HMU Academy: Domme School', url: hmuUrl }), true);

console.log('test-events-nyc-search-targets: ok');
console.log('bay slugs', bayHome.eventbriteSlugs.join(', '));
console.log('ny slugs', nyPreview.eventbriteSlugs.join(', '));
console.log('bay facebook example', bayQuery);
