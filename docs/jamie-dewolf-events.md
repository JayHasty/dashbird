# Jamie DeWolf — Ruckus and Rumpus

Oakland variety/comedy show hosted by **Jamie DeWolf** (spelling is DeWolf).
The show the events list was missing is **The Ruckus Revival**, also billed as
**Ruckus and Rumpus Revival** (site logo file: “Rucks & Rumpus”). It was formerly
Tourettes Without Regrets. “Rompus” in the dev ticket is this show.

## Where dates are published

| URL | What it is |
| --- | --- |
| https://theruckusrevival.com/ | Public site. `ruckusandrumpusrevival.com` redirects here. |
| https://theruckusrevival.com/upcoming-shows | Squarespace page. Collection `itemCount` is 0. Homepage block still says `* SHOW DATE *`. Not a calendar. |
| https://theruckusrevival.com/tickets | “Join the email list… when tickets for upcoming shows are available.” Social links only besides the Eventbrite button. |
| https://www.eventbrite.com/o/the-ruckus-revival-68396526553 | Organizer profile. This is the human calendar page. |
| https://www.eventbrite.com/api/v3/destination/organizers/68396526553/events/?page_size=20 | **Poll this.** Public Eventbrite destination JSON, no token. `events` is the upcoming list. |
| https://ruckusshow.eventbrite.com | Vanity host. Redirects to one featured event, not the list. Do not poll it. |
| https://www.instagram.com/theruckusrevival | Social only. |
| https://www.facebook.com/theruckusrevival | Social only. |
| https://tixr.com/groups/publicsf/Blitzmas | One completed show told buyers tickets had moved here. Tixr answered 403 (captcha) to a plain fetch. Not a list endpoint. |

Instagram is not the source. The Squarespace upcoming page is empty, so a
generic webpage listing of `theruckusrevival.com` will not surface shows.

## Live check (2026-12-14)

Polled the destination URL once. HTTP 200, body `{"events":[]}` — **no upcoming
events**. The organizer HTML (`__NEXT_DATA__`) agreed: `upcomingEventsTotal: 0`.

Last listing on that organizer: **Blitzmas! A Very Ruckus Holiday Show**,
Thu 2026-12-10 8:00–11:00pm America/Los_Angeles at Public Works, 161 Erie Street,
San Francisco. Status `completed`. Summary pointed at the Tixr URL above.

So the feed was empty because the next show was not on sale yet, not because
the host only posts on Instagram.

## Module

`src/lib/events-finder-jamie-dewolf.js` exports `loadJamieDeWolfEvents()`.
It fetches the destination URL (hardcoded; still passed through
`looksLikePublicHttpUrl` / `assertPublicHttpUrl`), normalizes `events`, and
caches at `data/jamie-dewolf-events-cache.json` (6h). Source id on each row is
`jamie-dewolf`. An empty `events` array is a successful poll.

`JAMIE_DEWOLF_EVENTS_URL` may override the poll URL; that override is checked
with `assertPublicHttpUrl` before fetch. Off-site links found in a summary
(such as Tixr) are stored on `raw.externalTicketUrl` and are not fetched.

## Parent must wire the feed

This ticket did not edit `events-finder-sources.js` or
`src/routes/events-finder-events.js`.

In `src/routes/events-finder-events.js`:

```js
import { loadJamieDeWolfEvents } from '../lib/events-finder-jamie-dewolf.js';
```

Inside the ingest `Promise.all`, next to dorkbotSF:

```js
take(
  'jamieDeWolf',
  loadJamieDeWolfEvents(process.env, { forceRefresh: force }).catch((e) => ({
    ok: false,
    events: [],
    fromCache: false,
    error: String(e?.message || e),
  })),
),
```

And on the ingest result object:

```js
jamieDeWolf: sources.jamieDeWolf || { ok: false, events: [] },
```

Optional, same files other agents own:

- `src/lib/events-finder-sources.js` — host row for `theruckusrevival.com`
  pointing at the organizer poll URL above.
- `src/lib/events-finder-store.js` — `SOURCE_PREF['jamie-dewolf'] = 4`.
- `.gitignore` — `data/jamie-dewolf-events-cache.json` (same as the other event caches).
