# Trip City Discovery Playbook — Reusable Tool Write-Up

This is the step-by-step operating manual for discovering local events (including Instagram-only flyers and local calendars that never hit Eventbrite/Meetup) for **any new trip city**, and for **reusing saved city memory** on repeat destinations like Puerto Rico (`docs/trip-cities/puerto-rico.json`) so you only search for *new* venues next time.

---

## Part 1 — How to Run This Process for Any New City

When you add a new trip in Dashbird (with `startDate`, `endDate`, and drawn `polygons` in `data/trips.json`):

### Step 1 — Reverse-geocode the drawn map polygons
1. Read the trip record from `data/trips.json`.
2. Compute the centroid & bounding box of each drawn polygon and reverse-geocode it (Nominatim) to get exact **neighborhood names** (e.g. *Viejo San Juan, La Perla/Puerta de Tierra, Río Piedras, Isla Verde*).
3. Keep the raw polygons as the ground-truth spatial filter (`eventInsidePolygons()` in `src/lib/trip-geo.js`).

### Step 2 — Check if a City Memory File already exists
Look for `docs/trip-cities/<city-slug>.json` (e.g. `docs/trip-cities/puerto-rico.json`).
- **If it exists (repeat city):**
  - Load `instagramWatchlist.active` + `collabDiscovered` and `fallbackCalendars` directly — **do not** re-search the known venues or pay Apify to scrape handles in `skipOnInstagram`.
  - Run only the `discoveryQueriesForNewVenues` web searches (1–2 minutes) to spot **newly opened venues, new promoters, or new local calendars** and append them to the city file.
- **If it does not exist (brand-new city):**
  - Build a seed list of **15–25 public Instagram handles** across 3 buckets:
    1. **Citywide / cultural event roundups & municipal accounts** (highest recall across neighborhoods: local alt-weeklies, cultural institutes, city parks/tourism, museums).
    2. **Live music / nightlife / cultural venues inside each drawn polygon** (clubs, salsa/jazz bars, indie rooms, rooftops, community spaces).
    3. **Local promoters & collectives** (usually easiest to find via Collab posts in Step 3).

### Step 3 — Rolling Instagram post scrape + free Vision OCR (time-boxed)
Run `scripts/test-trip-instagram-flyers.mjs` with a **hard stop date** so it only runs leading up to the trip and then stops:

```bash
# Dry-run first (checks trip dates, polygons, stop-date gate, Apify free credits — $0)
node scripts/test-trip-instagram-flyers.mjs --city puerto-rico --dry-run

# Live run (capped at $0.35 Apify; $0 OpenRouter free vision; auto-stops after --stop-after)
node scripts/test-trip-instagram-flyers.mjs --city puerto-rico --trip "San Juan" --stop-after 2026-12-20

# Re-parse cached raw posts without spending Apify credits ($0)
node scripts/test-trip-instagram-flyers.mjs --city puerto-rico --from-cache
```

What the pipeline does under the hood:
1. **Hard stop-date gate:** Checks today's date in the destination timezone against `--stop-after`. Past the cutoff, refuses to call Apify.
2. **Apify post scrape (`apify/instagram-post-scraper`):** Pulls the last `8` posts per active handle newer than ~2–3 weeks before `startDate` (`skipPinnedPosts: false`, `includeMusicData: false`, `maxTotalChargeUsd=0.35`, ~$0.0017/post on Free plan). Caches raw items to `tmp/<city>-ig-raw.json`.
3. **Collab-account harvesting:** Any partner promoter/aggregator handle returned on a venue's Collab post (e.g. `@sabrrroso`, `@vivapr.co`) is recorded for the city memory file.
4. **Candidate scoring & flyer vision OCR:** Scores posts for dates/event cues and short-caption image/carousel flyers; validates every image URL via `assertPublicHttpUrl()`; downloads up to 2 images as base64; sends caption + images + publish timestamp to Dashbird's free OpenRouter vision chain (`src/lib/free-model-chat.js`: `google/gemma-4-31b-it:free` → `nvidia/nemotron-3.5-super-vl:free`, **$0**) with a multi-event, multilingual extraction prompt.
5. **Deterministic date & polygon filtering:** Filters with `eventOverlapsWindow(ev, startDate, endDate)`, geocodes venues (using known venue coordinates first, then bounded Nominatim), splits results into **Inside Mapped Areas** vs **Nearby / Unpinned**, and dedupes by normalized title + start day.

### Step 4 — Zero-yield audit → Fallback web / Facebook / ticketing calendars
Every run outputs `zeroYieldAccounts` (accounts that returned an IG error or 0 in-window events). For each zero-yield handle:
1. **Classify the failure:**
   - `Restricted profile` (usually 18+/21+ alcohol or media gate blocking logged-out scrapers) → move to `skipOnInstagram`, find its public web calendar.
   - `not_found` / `no_items` → move to `skipOnInstagram`, look up official site or Facebook page.
   - `Posts scraped, 0 in-window events` → check official website / local ticketing site to distinguish **"genuinely no events on those dates"** from **"events live on their website/ticketing page instead of IG"**.
2. **Capture the city's primary local ticketing & guide sites** (almost every non-US-mainland or regional city has 1–2 dominant local platforms that Eventbrite/Meetup miss — e.g. `plateapr.com`, `vivapr.co`, `ticketera.com`, `boletos.prticket.com` in Puerto Rico).
3. **Save recurring schedules** (e.g. *"La Factoría: live salsa Sun/Mon 10 PM–2 AM"*, *"Cannon Club: live piano/jazz nightly 6:30–9:30 PM"*) — venues rarely post a fresh flyer for weekly residencies.

### Step 5 — Persist the City Memory File
Write everything learned into `docs/trip-cities/<city-slug>.json` so the next trip to that city starts warm:
- `instagramWatchlist.active` (verified high-signal handles + venue coordinates)
- `instagramWatchlist.collabDiscovered` (promoters surfaced via Collab posts)
- `instagramWatchlist.skipOnInstagram` (restricted/dead handles + replacement URLs)
- `fallbackCalendars` (local guides, ticketing platforms, venue websites, recurring schedules)
- `discoveryQueriesForNewVenues` (web queries to find *new* venues next visit)

---

## Part 2 — How to Make This Run Automatically Next Time You Add a Trip

Dashbird already does part of this in `src/lib/trips-store.js` and `src/lib/trip-research.js` (it detects flights from Gmail, lets you draw polygons, searches event sites, and clears events after `endDate` while keeping `platforms`). To make the **entire** workflow above run automatically whenever you confirm a trip:

### 1. Load City Memory automatically on trip creation (`src/lib/trip-research.js`)
- Map `trip.city` / `trip.stateAbbrev` / `trip.countryCode` → `docs/trip-cities/<slug>.json` (e.g. any trip in Puerto Rico loads `puerto-rico.json`).
- Automatically pre-seed `trip.platforms` with `fallbackCalendars` (high-priority sites first) **without** having to rediscover them from scratch.
- Run one lightweight web search (`discoveryQueriesForNewVenues`) and ask the free model to return **only venues/calendars not already present** in the city file, saving newly discovered ones as candidates for review.

### 2. Upgrade `eventsFromPlatform()` to parse HTML calendars without inline coordinates
Right now `src/lib/trip-research.js` only keeps events that have **both** JSON-LD `schema.org/Event` **and** embedded `lat`/`lon` on the listing page — which is why `plateapr.com/eventos`, `vivapr.co`, `ticketera.com`, and `boletos.prticket.com` returned `events=0` even though they have rich event lists.
To fix that automatically for every city:
1. If `parsePublicEventHtml()` returns 0 events (or events missing `lat`/`lon`), fall back to extracting visible page text/links → one `openRouterChatJson()` call (free model, $0) to parse dated events for `[trip.startDate, trip.endDate]`.
2. Geocode venue names via Nominatim (bounded to the trip's polygon bounding box, cached on disk) before running `eventInsidePolygons()`.
3. Keep high-confidence in-city events that couldn't be street-geocoded as `unmapped: true` (shown in a secondary "San Juan — check address" section instead of silently dropped).

### 3. Optional bounded Instagram pass tied to trip lifecycle
- Trigger the Instagram watchlist pass (`apify/instagram-post-scraper` + `freeModelChat` vision) **only** when:
  1. The trip is `status === 'active'` and has `polygons.length > 0`.
  2. Today is within `[trip.startDate - 10 days, trip.startDate]` (the exact lead-up window — automatically stops once the trip starts, or on a configurable `trip.instagramStopAfter` date!).
  3. Apify remaining monthly free budget is above a safety floor (e.g. `>= $1.00`) and each run has a hard `maxTotalChargeUsd: 0.35` ceiling + at-most-once-every-48h cache per trip.
- Merge extracted IG events directly into `trip.events` with `source: "Instagram (@handle)"`, deduped by normalized title + date against Eventbrite/Platea/StayHappening.
- Auto-append any `zeroYieldAccounts` with `Restricted profile` / `not_found` to the city file's `skipOnInstagram` list so subsequent runs never waste credits on them again.
