# First Thursdays and Oakland First Fridays

Checked 2026-12-14. The events catalog does not ingest these series. Cool Happenings left two undated rows that are not the calendars below.

## What each city actually calls the night

**San Francisco — Free First Thursdays.** Museum of Craft and Design, 2569 3rd St. Free admission on the first Thursday of the month, 12:00–5:00 PM. The museum says there is no Free First Thursday in September (closed for install).

- Home: https://sfmcd.org/
- Hours: https://sfmcd.org/visit/
- Next listing on the homepage and Tribe calendar: **January 7, 2027, 12:00–5:00 PM**
- API: `https://sfmcd.org/wp-json/tribe/events/v1/events?search=Free+First+Thursdays`

`sffirstthursday.com` is a parked domain (ParkLogic). It is not a calendar. Berkeley Art Museum also runs Free First Thursdays (January 7, 2027). That series is Berkeley, so this module does not ingest it.

**Oakland — First Friday, two organizations.** Nothing current calls itself First Thursdays.

- **Oakland Art Murmur First Friday** (https://oaklandartmurmur.org/first-friday/) is the gallery walk in Uptown, Koreatown/Northgate, and downtown. The page says galleries stay open on First Friday even when the street festival is cancelled. Next first Friday after 2026-12-14 is **January 1, 2027**. The program page does not print a clock; events use 5:00 PM, which is the start time on Art Murmur’s “Open First Friday” listings. January 1 is New Year’s Day, so the description says to confirm hours.
- **Oakland First Fridays** (https://www.oaklandfirstfridays.org/) is the Telegraph Avenue street festival (West Grand to 27th). The homepage says **NEXT FIRST FRIDAY EVENT: TBD** and that November 2026 was cancelled. No dated street-festival event is emitted while that line stays TBD.

## What the events page shows today

The SQLite catalog (`data/events-finder.db`, 989 events on 2026-12-14) has no Museum of Craft and Design Free First Thursdays row and no dated Oakland Art Murmur or Oakland First Fridays row. Undated rows are still listed (`start_at IS NULL` is included). These two Cool Happenings rows can appear with no date:

| id | title | city | url |
| --- | --- | --- | --- |
| `coolstuff:e3e2ad74cd8f` | First Thursday Art Walk | Oakland | `https://sffirstthursday.com` (parked) |
| `coolstuff:336cc3e20ce2` | First Fridays : Northbeach SF Art night | Oakland | North Beach Instagram |

The city on both rows came from neighboring Cool Happenings text. Neither is the MCD series or the Oakland Art Murmur walk.

After `fetchFirstThursdayEvents` is wired, the default 4-week scrape window (through about 2027-01-11) keeps:

- Free First Thursdays — Museum of Craft and Design, 2027-01-07, 12:00–5:00 PM Pacific
- Oakland Art Murmur First Friday, 2027-01-01, 5:00 PM Pacific

February (MCD 2027-02-04, Art Murmur 2027-02-05) is emitted for a longer scrape-ahead window and dropped by the default 4-week ingest filter. The Telegraph street festival stays out until oaklandfirstfridays.org replaces TBD with a date.

## Date rule

Publish stamps are not the night of the series. Ignored:

- `datePublished` / `dateModified` / `article:published_time`
- `<time class="published|posted|entry-date">`
- “Posted / Published / Updated … Month D, YYYY”

A stale JSON-LD `startDate` on a past first Thursday (the MCD event page still had 2026-12-03) is not the upcoming night. An explicit schedule date that is the first Thursday or first Friday wins (`January 7 @ 12:00 PM – 5:00 PM` on the MCD homepage). If the page only states the monthly rule, the next first Thursday or first Friday is computed in `America/Los_Angeles`. A yearless “January 7” in December is the coming January, not last January.

## Module

`src/lib/events-finder-first-thursdays.js`

- `fetchFirstThursdayEvents(env, { forceRefresh })` — cache `data/first-thursdays-events-cache.json` (gitignored), 6 hours
- `parseMcdFirstThursdaysHtml`, `parseOaklandFirstFridaysHtml`, `parseArtMurmurFirstFridayHtml`
- Event `source` is `firstthursdays` (the catalog lowercases source ids)
- Every fetch goes through `assertPublicHttpUrl`, including the Tribe URL built from the literal API origin

Fixture test: `node scripts/validate-first-thursdays-parse.mjs`

## Wire-up

This file is not called from the events route yet.

1. `src/routes/events-finder-events.js` — import `fetchFirstThursdayEvents`. Add it next to dorkbotSF / Cool Happenings: quiet-hours stub, `take('firstThursdays', fetchFirstThursdayEvents(...))`, ingest result, and the GET status block (`ok`, `error`, `fromCache`, `stale`, `cachedAt`, `pageUrl`, `count`).
2. `src/lib/events-finder-sources.js` — catalog rows for `sfmcd.org`, `oaklandfirstfridays.org`, and `oaklandartmurmur.org`.
3. `src/lib/events-finder-store.js` — `SOURCE_PREF.firstthursdays` (same rank as dorkbotSF is fine).
4. `src/lib/events-finder-webpage-listings.js` — add `FIRST_THURSDAYS_WEBPAGE_SKIP_HOSTS` (`sfmcd.org`, `oaklandfirstfridays.org`, `oaklandartmurmur.org`) to `WEBPAGE_LISTING_SKIP_HOSTS`.
5. `public/js/panels/events-finder.js` and `events-finder-mobile.js` — `SOURCE_LABELS.firstthursdays` (for example `First Thursdays`). Host labels can show `sfmcd.org` and `oaklandartmurmur.org` from the event URL without that map.
6. Optional: delete the two undated Cool Happenings rows above after the stack is stopped, so the parked-domain “First Thursday Art Walk” does not sit next to the real series.
