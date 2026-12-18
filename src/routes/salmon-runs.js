import { Router } from 'express';
import { resolveDashboardWeatherLatLon } from '../lib/hero-weather-location.js';
import { calendarMonthInZone } from '../lib/dashboard-geo.js';
import { isEarthDebugShowInactive } from '../lib/earth-debug.js';
import { salmonRunEventsNear } from '../lib/salmon-runs-near.js';

const router = Router();

router.get('/', async (req, res) => {
  try {
    const { lat, lon } = await resolveDashboardWeatherLatLon();
    const tz = (process.env.WEATHER_TIME_ZONE || '').trim() || 'America/Los_Angeles';
    const locationLabel =
      (process.env.DASHBOARD_LOCATION_LABEL || '').trim() || 'Dashboard coordinates';

    const rawRad = process.env.SALMON_RUN_RADIUS_MI;
    const radiusMiles =
      rawRad != null && String(rawRad).trim() !== ''
        ? Math.min(200, Math.max(5, Number.parseFloat(String(rawRad))))
        : 50;

    const now = new Date();
    const month = calendarMonthInZone(now, tz);
    const debug = isEarthDebugShowInactive();

    const events =
      Number.isFinite(month) && month >= 1 && month <= 12
        ? salmonRunEventsNear(
            {
              lat,
              lon,
              month,
              radiusMiles,
            },
            { includeInactive: debug },
          )
        : [];

    const inMonth = events.filter((e) => e.inMonth);
    const pool = inMonth.length ? inMonth : debug ? events : [];
    const names = [];
    const seen = new Set();
    for (const e of pool) {
      const name = String(e.siteName || '').replace(/\s+/g, ' ').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      names.push(name);
    }
    const ref = pool.find((e) => typeof e.refUrl === 'string' && /^https?:\/\//i.test(e.refUrl.trim()));
    /** One strip row: a single salmon icon, every in-season location in the subtext. */
    /** @type {Array<{ earthType: string, label: string, detailLine: string, forecastUrl?: string }>} */
    const items = names.length
      ? [
          {
            earthType: inMonth.length ? 'salmon_run' : 'salmon_run_offseason',
            label: 'Salmon',
            detailLine: names.join(' · '),
            forecastUrl: ref?.refUrl?.trim() || undefined,
          },
        ]
      : [];

    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.json({
      ok: true,
      locationLabel,
      radiusMiles,
      month,
      timeZone: tz,
      earthDebugShowInactive: debug,
      itemCount: items.length,
      items,
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

export default router;
