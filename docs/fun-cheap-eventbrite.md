# Fun Cheap on Eventbrite

Canonical organizer page:

https://www.eventbrite.com/o/funcheap-474182202

Funcheap (`sf.funcheap.com`, organizer id `474182202`) tickets Bay Area comedy, including the **Hella Secret Comedy Show** series branded **HellaSecret** (speakeasy comedy, Desi comedy night, and sibling shows). There is no separate collection URL that stays current. The organizer page is the pin.

## City browse misses these shows

`fetchEventbritePublicListing` reads city `/d/{slug}/events/` plus category `/b/{slug}/{category}/` first pages. Checked 2026-12-14, these first pages did not contain organizer `474182202`, the HellaSecret Speakeasy series id `122771929145`, or the text `hellasecret`:

- https://www.eventbrite.com/d/ca--san-francisco/events/
- https://www.eventbrite.com/d/ca--oakland/events/
- https://www.eventbrite.com/b/ca--san-francisco/arts/
- https://www.eventbrite.com/b/ca--oakland/arts/

Keyword search (`?q=hella+secret+comedy`) ranks other promoters' similarly named shows. It is not a substitute for the organizer pin.

## Which clock is the show

Recurring series pages publish JSON-LD `startDate` as the **series origin**. HellaSecret Speakeasy's public event page says `2020-10-02`, not the next night. `parsePublicEventHtml` would keep that origin date. This module does not use it.

The organizer profile embeds `upcomingEvents`. The next performance is `start_date` + `start_time` + `timezone` (for example `2026-12-18` `19:00:00` `America/Los_Angeles` → `2026-12-19T03:00:00.000Z`). `published` on that object is not the show. A zero-length `end_time` equal to `start_time` is dropped.

The public events API lists each occurrence (no token):

https://www.eventbrite.com/api/v3/organizers/474182202/events/?status=live&order_by=start_asc&expand=venue

Use `start.utc` / `end.utc`. Ignore `published`, `created`, and `changed`. `changed` is when the listing was last edited, which sits next to a page scrape and is not the door time.

Profile cards use the series URL. API rows use the occurrence URL. Both are kept. The feed's series collapse keeps the earliest upcoming night per title and venue.

## Wire-up

`fetchFunCheapEvents` runs from `scheduleEventsFinderIngest` in `src/routes/events-finder-events.js` under the ingest key `funcheap` (cache `data/funcheap-events-cache.json`, same 6-hour pattern as the other pinned sites).

Normalized rows use `source: "eventbrite"` so existing Eventbrite labels apply. `raw.via` is `funcheap_organizer_profile` or `funcheap_organizer_api`.

`events-finder-sources.js`, the events store, geo, and the events-finder panels are unchanged.
