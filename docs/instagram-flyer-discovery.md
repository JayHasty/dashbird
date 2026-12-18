# Instagram Event Flyer Discovery — Process & San Juan Trip Pilot

Instagram has no structured Event object, no public chronological hashtag/location search, and indexes posts by **publish date** rather than **event date**. Most local flyers put the real date, time, venue, and cover charge inside a JPEG (or slide 3 of a carousel) with a vague caption like *"THIS SATURDAY!! link in bio"*.

Because you cannot pull an open city-wide firehose from Instagram, the workable process is a **curated local watchlist + rolling post scrape + vision OCR + polygon/date filter**, gated by a **hard stop date** so temporary trip pilots stop automatically.

---

## End-to-End Process

### Step 1 — Define the target window, polygons, and stop date
Read the trip record from `data/trips.json`:
- **Trip dates:** `startDate` through `endDate` (events must overlap this window via `eventOverlapsWindow()` in `src/lib/trip-geo.js`).
- **Mapped areas:** `trip.polygons` (drawn on the Trip map; events are checked with `eventInsidePolygons()`).
- **Hard stop date (`--stop-after`):** The script checks today's date in `America/Puerto_Rico` (or local dashboard timezone) before calling Apify. Once today is past the stop date, it refuses to scrape and exits cleanly. **No background cron or scheduler is registered** for a trip pilot.

### Step 2 — Curate a local Instagram seed watchlist (by mapped area)
Instead of searching hashtags (which Meta broke), build a focused seed list of **15–30 public accounts** that actually post event flyers in or around your mapped polygons:
- **Local event roundups & cultural institutions** (high recall across neighborhoods — weekly guides, city plazas, museums, cultural festivals)
- **Venues & bars inside each mapped polygon** (music venues, salsa/cocktail bars, rooftops, beach clubs, bookstores, cultural spaces)
- **Local promoters / collectives** (optional additions as you spot handles tagged on flyers from Step 3)

### Step 3 — Rolling post scrape via Apify (`apify/instagram-post-scraper`)
Pull recent posts from the watchlist using Dashbird's existing `APIFY_TOKEN`:
- **Actor:** `apify/instagram-post-scraper`
- **Lookback (`onlyPostsNewerThan`):** ~2–3 weeks before the trip start (e.g. `2026-12-01` for a Dec 20–30 trip) so you catch events announced weeks in advance, plus `skipPinnedPosts: false` so pinned monthly calendars aren't missed.
- **Per-profile cap (`resultsLimit`):** `8` posts per account (keeps total volume ~100–135 posts).
- **Spend cap (`maxTotalChargeUsd`):** `0.35` (at `$0.0017/post` on Apify's Free plan, ~120 posts costs ~$0.20, leaving plenty of your `$5/mo` free credits untouched).
- **Disk cache:** Raw posts are saved to `tmp/san-juan-ig-raw.json` so re-running parsing or tweaking filters with `--from-cache` costs **$0**.

### Step 4 — Flyer OCR & structured extraction via free Vision LLM
For each recent post (caption + image / up to 3 carousel slides):
1. Pre-screen out obviously non-event posts only when the caption is long and contains zero date/event/schedule cues (short-caption image/carousel posts are **always** sent to vision because pure flyers often have 1-line captions).
2. Download the flyer image(s) after validating every URL with `assertPublicHttpUrl()` (`src/lib/public-http-url.js`) and inline them as base64 data URIs (avoids Instagram CDN hotlink rejections).
3. Send post metadata (`username`, `timestamp` in `America/Puerto_Rico`, `locationName`, `caption`) + image(s) to Dashbird's free OpenRouter vision chain (`src/lib/free-model-chat.js`: `google/gemma-4-31b-it:free` → `nvidia/nemotron-3.5-super-vl:free`, **$0**).
4. Extract an array of **0, 1, or multiple** structured events per post (`title`, `start`, `end`, `venue`, `neighborhood`, `city`, `price`, `url`, `summary`, `confidence`), supporting both **Spanish and English** flyers and resolving relative dates (*"este sábado"*, *"tomorrow"*) against the post's publish timestamp.

### Step 5 — Date filter, geocode, polygon check, and dedupe
1. **Date gate:** Keep only events where `eventOverlapsWindow(ev, trip.startDate, trip.endDate)` is true (no LLM date-stretching; filtering happens deterministically in JS).
2. **Geocode:** If the venue is one of the watchlist's known physical venues, seed its verified coordinates; otherwise geocode `venue + neighborhood + San Juan, Puerto Rico` via Nominatim (bounded to Puerto Rico, rate-limited to 1 req/sec).
3. **Polygon gate:** Test `(lat, lon)` against `trip.polygons` with `eventInsidePolygons()`:
   - **Inside mapped areas:** confirmed inside one of your 4 drawn polygons.
   - **Nearby / unpinned:** falls on your trip dates in San Juan metro, either just outside a polygon boundary or missing an exact street address (surfaced separately so you don't miss a great flyer whose venue wasn't geocodable).
4. **Dedupe:** Collapse duplicate flyers (e.g., a venue post + a roundup repost of the same event on the same date) by normalized title + start date.

---

## San Juan Trip Pilot (Dec 18 – Dec 20, 2026)

This pilot targets your active trip in `data/trips.json`:
- **Destination:** San Juan, Puerto Rico
- **Trip dates:** `2026-12-20` to `2026-12-30`
- **Active window:** Starting today (`2026-12-18`) leading up to the trip (`--stop-after 2026-12-20` by default), then **stops automatically**.
- **Mapped polygons (4):**
  1. **Viejo San Juan (Old San Juan) & Puerta de Tierra** (`18.4575..18.4709, -66.1264..-66.0995`)
  2. **Old San Juan North Shore / La Perla / Escambrón / Condado West** (`18.4621..18.4720, -66.1216..-66.0829`)
  3. **Río Piedras** (`18.4063..18.4299, -66.0593..-66.0205`)
  4. **Isla Verde** (`18.4261..18.4670, -66.0418..-65.9918`)

### Seed Watchlist (17 accounts)
| Area | Handles |
| --- | --- |
| Citywide / Cultural Roundups | `@plateapr`, `@icppr`, `@sjciudadcapital`, `@museodesj`, `@discoverpuertorico` |
| Viejo San Juan / Puerta de Tierra (Polygons 1 & 2) | `@lafactoriapr`, `@latabernalupulo`, `@laverguenzaprchinchorro`, `@scryer.rum`, `@the.cannon.club`, `@los3cuernos` |
| Río Piedras (Polygon 3) | `@latarima.pr`, `@libros787` |
| Isla Verde (Polygon 4) | `@vivobeachclub_`, `@oceanlabbrewingco`, `@elsanjuanhotel`, `@clubbrava` |

---

## How to Run

```bash
# 1. Dry run (verify trip dates, polygons, Apify remaining credit, and stop-date gate — $0)
node scripts/test-trip-instagram-flyers.mjs --dry-run

# 2. Live test run (scrapes watchlist via Apify capped at $0.35 + parses flyers via free vision)
node scripts/test-trip-instagram-flyers.mjs

# 3. Re-parse or adjust filters from cached raw posts without spending any Apify credits ($0)
node scripts/test-trip-instagram-flyers.mjs --from-cache

# 4. Optional: extend stop date if you also want to re-check once during the trip
node scripts/test-trip-instagram-flyers.mjs --stop-after 2026-12-30
```

Outputs are written to `tmp/` (gitignored):
- `tmp/san-juan-ig-raw.json` — raw Apify posts + run cost metadata
- `tmp/san-juan-ig-events.json` — all extracted events + polygon/date classification
- `tmp/san-juan-ig-report.md` — readable summary grouped by **Inside Mapped Areas** vs **Nearby / Unpinned**

---

## Known Limitations & What Stops Automatically

- **Stories-only flyers** are not scraped (requires risky session cookies and costs significantly more).
- **One-off promoters** not on the watchlist only appear if reposted/tagged by a venue or roundup account you watch (tip: check `@mentions` on extracted flyers to grow a watchlist during a trip).
- **Automatic stop:** After `2026-12-20` (the default `--stop-after` date), running the script without `--from-cache` exits immediately with a stop-date message and makes **zero** Apify calls. Because nothing is wired into `server.js` or a cron timer, nothing runs in the background once the pilot ends.

---

## Pilot Run Log (Dec 18, 2026)

- **Apify run:** `apify/instagram-post-scraper` — `SUCCEEDED`, 78 valid posts across 22 handles (13 seed accounts + 9 Collab partner accounts), **$0.2133** charged against Free monthly credits.
- **Vision extraction:** 35 top candidate posts inspected via OpenRouter free vision (`nvidia/nemotron-3.5-super-vl:free`, **$0**); 27 dated events extracted, 10 overlapping `2026-12-20`–`2026-12-30` (5 inside mapped polygons, 5 nearby/unpinned).
- **Real-world gotchas observed:**
  - **Age/login-restricted accounts:** `@plateapr` and `@oceanlabbrewingco` returned `Restricted profile` (alcohol/age gates block logged-out scrapers).
  - **Dead/private handles:** `@the.cannon.club` (`not_found`) and `@los3cuernos` (`no_items`).
  - **Collab-post bonus:** Watching venues like `@lafactoriapr` automatically pulled in promoter Collab posts (e.g. `@sabrrroso` salsa vinyl nights) without needing to know the promoter handle up front.
  - **Multi-day exhibits:** Ongoing exhibitions (e.g. `@icppr` Tite Curet Alonso & Máscaras y Tradiciones) sometimes post multiple reminders with different publish dates or mention end dates only in the description.

---

## Zero-Yield Venues & Fallback Calendars (Web / Facebook / Ticketing)

Whenever an Instagram account is blocked (`Restricted profile`), missing (`not_found`), or only posts vibe/drink photos without dates, check its fallback web/Facebook/ticketing calendar. Every run of `scripts/test-trip-instagram-flyers.mjs` now logs a `zeroYieldAccounts` list automatically.

| Account | Area | Why IG Returned 0 | Fallback Calendar / Page | Dec 20–30, 2026 Findings |
| --- | --- | --- | --- | --- |
| `@plateapr` | Citywide roundup | `Restricted profile` (age/login gate) | [plateapr.com/eventos](https://www.plateapr.com/eventos) · [Navidad 2026](https://www.plateapr.com/eventos/navidad) | **High-yield public calendar!** Gran Mercado Navideño at Parque Luis Muñoz Rivera (Dec 19–27, Free), Full Moon Yoga at El Morro (Dec 21 6:45 PM, Free), Navidad en La Placita (Dec 24, Free), Bazar Navideño en La Isla (Dec 23), Museo de San Juan painting workshop (Dec 26 10 AM, Free), La Ñapa market & Festival del Edén (Dec 27) |
| `@the.cannon.club` | Viejo San Juan | `not_found` | [thecannonclub.com](https://thecannonclub.com/) · [facebook.com/CannonClubPR](https://www.facebook.com/CannonClubPR/) | **Live piano/jazz nightly 6:30–9:30 PM** (215 Calle San Sebastián; $10 OnStage Piano Room cover, free general/garden seating) |
| `@lafactoriapr` | Viejo San Juan | 3 posts (Dec 19 collab only) | [lafactoriavsj.com](https://lafactoriavsj.com/) · [SalsaVida](https://www.salsavida.com/event/puerto-rico/san-juan/live-salsa-at-la-factoria/) | **Live Salsa (La 51) Sun & Mon 10 PM–2 AM** (Dec 20, 21, 27, 28, Free) in Shing A'Ling; DJs Tue–Sat; electronic DJs in El Final Fri–Tue |
| `@vivobeachclub_` | Isla Verde | 5 vibe/drink posts | [vivobeachclub.com](https://vivobeachclub.com/) · [Ticketera venue page](https://www.ticketera.com/events/venue/vivo-beach-club) | **Confirmed no Dec shows** — 2026 concert season ended Nov 15; next Ticketera dates are March 2027 |
| `@oceanlabbrewingco` | Isla Verde | `Restricted profile` (21+ alcohol gate) | [oceanlabbrewery.com](https://oceanlabbrewery.com/) · [Ticketera PR](https://www.ticketera.com/puerto-rico) | No Dec 20–30 ticketed events at Isla Verde (next Ticketera event is Jan 2, 2027 at San Patricio Plaza) |
| `@latabernalupulo` | Viejo San Juan | 3 posts (Dec 12 beer run only) | [latabernalupulo.com](https://www.latabernalupulo.com/) · [facebook.com/tabernalupulo](https://www.facebook.com/tabernalupulo) | Open daily 11 AM–1/2 AM (50 rotating craft taps on Untappd); no special Dec 20–30 event calendar |
| `@laverguenzaprchinchorro` | Viejo San Juan | 8 vibe/happy-hour posts | `laverguenzapr.com` (280 Calle Norzagaray) | Casual chinchorro bar; live music typically Sundays in the adjacent alleyway |
| `@scryer.rum` | Viejo San Juan / Río Piedras | 2 promo posts | `scryerrum.com` · Eventbrite / StayHappening | Barrelhouse rum tours ($30, bookable on website); Dec 19 Río Piedras show was cancelled; no Dec 20–30 shows listed |
| `@los3cuernos` | Viejo San Juan | `no_items` | No public calendar | Casual dive/chichaito bar (open daily 11 AM–2 AM); no scheduled events |
| `@latarima.pr` | Río Piedras | 1 old zine post | Local zine, not a venue | Replace with venue/guide sites below |
| `@libros787` | Río Piedras | 8 book-catalog posts | `libros787.com` | Online/pickup bookstore on Paseo de Diego; no Dec 20–30 events posted |

### High-Value Local Calendars to Add to the San Juan Trip Panel
These public non-Instagram calendars surfaced directly from the fallback search (and cover events missing from Eventbrite/Meetup):
- **[Platea PR Events](https://www.plateapr.com/eventos)** — Puerto Rico's strongest curated local calendar (markets, free cultural events, live music, workshops)
- **[VIVA PR Live Music](https://vivapr.co/en/eventos/musica-en-vivo)** — San Juan concerts, residencies, salsa/bomba nights, and Shipwreck Studios (Old San Juan) electronic shows
- **[Ticketera Puerto Rico](https://www.ticketera.com/puerto-rico)** — Primary local concert/theater/comedy ticketing (e.g. Ozuna at Coliseo Dec 26, Les Misérables at CBA Dec 18–27, Comedy Lab at Hotel Rumbao in Old San Juan)
- **[PRTicket](https://boletos.prticket.com/)** — Local sports & venues (e.g. Cangrejeros de Santurce winter league baseball at Hiram Bithorn on Dec 23, 26, 28, 29 at 7 PM, $12+)


