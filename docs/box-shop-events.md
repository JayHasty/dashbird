# The Box Shop events

The Box Shop is a San Francisco arts and community space in Bayview–Hunters Point. It is the venue in the Events “look for” list (`box shop`), not a packaging retailer.

## Where events are published

| | |
| --- | --- |
| Site | https://boxshopsf.org/ |
| Calendar (source of truth) | https://boxshopsf.org/events |
| Machine-readable list | https://boxshopsf.org/events?format=json (`upcoming[]`) |
| Current address (site footer) | 951 Hudson Ave, San Francisco, CA 94124 |
| Planned building (about page; not the events pin) | 1265 Van Dyke Avenue, Bayview |
| Facebook page | https://www.facebook.com/boxshopsf |
| Luma calendar (RSVP for some shows) | https://luma.com/boxshop |

The calendar is Squarespace. Event pages are `/events/<slug>`. Some descriptions link out to a Luma RSVP (`luma.com/…`). Facebook is a page, not wired as a pinned host.

Live check on 2026-12-14: `/events` and `?format=json` both returned one show, **Holidaze Market & Light Up the Night Party** (Sunday Dec 13, 2026, 4:00–10:00pm Pacific). HTML marked that row `eventlist-event--past`. JSON still listed it under `upcoming`, with blank address fields and the Squarespace empty-location map pin in lower Manhattan (`40.7207559`, `-74.0007613`).

## What already reaches the feed

The venue calendar is **not** ingested on its own.

- **Webpage listings** do not pin `boxshopsf.org`. Bookmarks and the built-in pins are other sites (Prescott, Artisans, and similar).
- **Luma pins** (`docs/luma-calendar-pins.md`) do not include `https://luma.com/boxshop`. City discover (`luma.com/sf`) is pinned, but the Luma cache has not been holding Box Shop rows.
- **Facebook** Apify cache has no Box Shop events. `facebook.com/boxshopsf` is not in the pinned-host list.
- **Cool Happenings** sometimes carries one outbound link when that list mentions a Box Shop show (a Holidaze URL showed up as “BoxShop Xmas market”). That is Richie’s list, not the venue calendar.
- **Intake Gmail** stored one Luma mailer for Holidaze (`https://luma.com/kygbsxgx`, venue “The Box Shop”). That path only sees shows they email.

## Why a generic webpage pin drops them

`events-finder-webpage-listings.js` can parse Squarespace, and a bookmark of `/events` would still miss or mis-place this calendar:

1. The HTML parser skips `eventlist-event--past`. Squarespace adds that class once it treats the show as started, so a same-day event disappears before the usual 12-hour grace window. If every visible row is tagged past, the parser then falls through to JSON.
2. JSON items with a blank address still include the Manhattan template pin, and the generic parser stores those coordinates with `city: null`. The feed’s default radius is 25 miles, so that pin looks thousands of miles from home. Host inference (`boxshopsf` ends in `sf`) can sometimes substitute the San Francisco centroid, but only while the event URL stays on that host.

## Module

`src/lib/events-finder-box-shop.js`

- `fetchBoxShopEvents` loads the literal JSON URL, and the HTML page only if JSON is unavailable. Both fetches go through `assertPublicHttpUrl`.
- Blank-address items keep **The Box Shop**, **San Francisco**, and **951 Hudson Ave**. The Manhattan pin is discarded (`lat` / `lon` null) so distance uses the San Francisco city centroid.
- A real Squarespace address and a non-default pin are kept.
- HTML rows tagged `--past` are still normalized; `selectBoxShopWindow` keeps starts from 12 hours ago through 120 days.
- `source` is `boxshop`. A Luma URL in the description is stored on `raw.ticketUrl` and does not replace the boxshopsf.org event URL.
- Cache file: `data/boxshop-events-cache.json` (~6h). Overrides: `BOXSHOP_EVENTS_CACHE_PATH`, `BOXSHOP_EVENTS_CACHE_MS`.

Fixture test: `node scripts/validate-box-shop-parse.mjs`

## What the parent must wire

This file is not called from the ingest route yet. Other agents own the shared events files, so this change stops at the module.

1. `src/routes/events-finder-events.js` — `import { fetchBoxShopEvents } from '../lib/events-finder-box-shop.js'`, `take('boxshop', fetchBoxShopEvents(process.env, { forceRefresh: force }))` beside dorkbotSF / Cool Happenings, and include `boxshop` in the ingest result and the status block (`pageUrl`, `via`, `count`).
2. `src/lib/events-finder-store.js` — add `boxshop` to `SOURCE_PREF` (use `4`, same as dorkbotSF) so a same-day Cool Happenings or Gmail duplicate does not beat the venue calendar.
3. `src/lib/events-finder-sources.js` — host strategy for `boxshopsf.org` (`public_pages`, wired, page `https://boxshopsf.org/events`).
4. `src/lib/events-finder-webpage-listings.js` — add `boxshopsf.org` to `WEBPAGE_LISTING_SKIP_HOSTS` (constant `BOX_SHOP_WEBPAGE_SKIP_HOST`) so a bookmark does not also run the generic parser and reintroduce the Manhattan pin.
5. `public/js/panels/events-finder.js` and `events-finder-mobile.js` — `SOURCE_LABELS.boxshop = 'The Box Shop'`. Desktop already shows the host `boxshopsf.org` when the event URL is on that site. Events still appear in the catalog without this label.
6. Optional complements, not a substitute for the Squarespace calendar: add `https://luma.com/boxshop` to `docs/luma-calendar-pins.md`, and `https://www.facebook.com/boxshopsf` to Facebook pinned hosts. Do not run Apify for this.

No new paid API. No Settings → Costs line.
