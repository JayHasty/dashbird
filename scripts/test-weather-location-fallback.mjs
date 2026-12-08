import assert from 'node:assert/strict';

let calls = 0;
globalThis.fetch = async (url) => {
  calls += 1;
  const target = String(url);
  if (target.includes('/us/94110')) {
    return {
      ok: true,
      json: async () => ({
        places: [{
          latitude: '37.75',
          longitude: '-122.42',
          'place name': 'San Francisco',
          'state abbreviation': 'CA',
          state: 'California',
        }],
      }),
    };
  }
  throw new TypeError('fetch failed');
};

const { resolveDashboardWeatherLatLon } = await import('../src/lib/hero-weather-location.js');

const fallbackEnv = {
  WEATHER_ZIP: '94608',
  WEATHER_LAT: '37.848',
  WEATHER_LON: '-122.253',
};
const failed = await resolveDashboardWeatherLatLon(fallbackEnv);
assert.equal(failed.lat, 37.848);
assert.equal(failed.lon, -122.253);
assert.equal(failed.zip, null);
assert.equal(calls, 1);

const again = await resolveDashboardWeatherLatLon(fallbackEnv);
assert.equal(again.lat, 37.848);
assert.equal(calls, 1);

const zipEnv = {
  WEATHER_ZIP: '94110',
  WEATHER_LAT: '1',
  WEATHER_LON: '2',
};
const placed = await resolveDashboardWeatherLatLon(zipEnv);
assert.equal(placed.place, 'San Francisco, CA');
assert.equal(placed.zip, '94110');
assert.equal(placed.lat, 37.75);
const placedAgain = await resolveDashboardWeatherLatLon(zipEnv);
assert.equal(placedAgain.place, 'San Francisco, CA');
assert.equal(calls, 2);

console.log('weather location fallback ok');
