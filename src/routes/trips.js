/**
 * Trip API. LAN is open. Cloud stays behind the existing dashboard gate.
 * This route is not auth-exempt. Search spends the usual free-model and page-fetch budget.
 */
import { Router } from 'express';
import express from 'express';
import { dashboardToday, geocodePlace } from '../lib/trip-geo.js';
import { citySlugForTrip, loadCityMemoryForTrip } from '../lib/trip-city-memory.js';
import { searchTripInstagram } from '../lib/trip-instagram.js';
import { searchOneTripPlatform, searchTripEvents } from '../lib/trip-research.js';
import {
  addTripPlatform,
  confirmTrip,
  createManualTrip,
  dismissTrip,
  loadTrips,
  setTripPlace,
  setTripPolygons,
  setTripWhatsappScrape,
  skipTripEvent,
  unskipTripEvent,
  updateTrips,
  upsertTripEvents,
} from '../lib/trips-store.js';

const router = Router();
router.use(express.json({ limit: '64kb' }));

const ID_RE = /^[0-9a-f-]{36}$/i;
/** @type {Set<string>} */
const searching = new Set();

/**
 * @param {string} id
 * @param {import('express').Response} res
 * @returns {boolean}
 */
function badId(id, res) {
  if (ID_RE.test(id)) return false;
  res.status(400).json({ ok: false, error: 'That trip is gone.' });
  return true;
}

router.get('/', async (_req, res) => {
  try {
    const state = await loadTrips();
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      ok: true,
      today: dashboardToday(),
      lastGmailScanAt: state.lastGmailScanAt,
      trips: state.trips,
    });
  } catch (e) {
    console.warn('[trips] load', e?.message || e);
    res.status(500).json({ ok: false, error: 'Could not load trips.' });
  }
});

router.post('/', async (req, res) => {
  try {
    const result = await createManualTrip(req.body || {});
    res.status(result.ok ? 200 : 400).json(result);
  } catch (e) {
    console.warn('[trips] create', e?.message || e);
    res.status(500).json({ ok: false, error: 'Could not add that trip.' });
  }
});

router.post('/:id/confirm', async (req, res) => {
  if (badId(req.params.id, res)) return;
  try {
    const result = await confirmTrip(req.params.id, req.body || {});
    res.status(result.ok ? 200 : 400).json(result);
  } catch (e) {
    console.warn('[trips] confirm', e?.message || e);
    res.status(500).json({ ok: false, error: 'Could not confirm that trip.' });
  }
});

router.post('/:id/dismiss', async (req, res) => {
  if (badId(req.params.id, res)) return;
  try {
    const result = await dismissTrip(req.params.id);
    res.status(result.ok ? 200 : 404).json(result);
  } catch (e) {
    console.warn('[trips] dismiss', e?.message || e);
    res.status(500).json({ ok: false, error: 'Could not dismiss that trip.' });
  }
});

router.get('/geocode', async (req, res) => {
  const q = String(req.query?.q || '').trim().slice(0, 160);
  if (q.length < 2) {
    res.status(400).json({ ok: false, error: 'Enter a city or neighborhood.' });
    return;
  }
  try {
    const geo = await geocodePlace(q);
    if (!geo) {
      res.status(404).json({ ok: false, error: 'Could not find that place. Try a city name.' });
      return;
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ ok: true, geo });
  } catch (e) {
    console.warn('[trips] geocode', e?.message || e);
    res.status(500).json({ ok: false, error: 'Could not look up that place.' });
  }
});

router.post('/:id/place', async (req, res) => {
  if (badId(req.params.id, res)) return;
  try {
    const result = await setTripPlace(req.params.id, req.body?.place);
    res.status(result.ok ? 200 : 400).json(result);
  } catch (e) {
    console.warn('[trips] place', e?.message || e);
    res.status(500).json({ ok: false, error: 'Could not update that place.' });
  }
});

router.put('/:id/areas', async (req, res) => {
  if (badId(req.params.id, res)) return;
  try {
    const polygons = Array.isArray(req.body?.polygons) ? req.body.polygons : [];
    const result = await setTripPolygons(req.params.id, polygons);
    res.status(result.ok ? 200 : 400).json(result);
  } catch (e) {
    console.warn('[trips] areas', e?.message || e);
    res.status(500).json({ ok: false, error: 'Could not save those areas.' });
  }
});

router.post('/:id/sites', async (req, res) => {
  if (badId(req.params.id, res)) return;
  try {
    const result = await addTripPlatform(req.params.id, req.body || {});
    res.status(result.ok ? 200 : 400).json(result);
  } catch (e) {
    console.warn('[trips] add site', e?.message || e);
    res.status(500).json({ ok: false, error: 'Could not add that site.' });
  }
});

router.post('/:id/sites/:platformId/search', async (req, res) => {
  const id = req.params.id;
  const platformId = String(req.params.platformId || '');
  if (badId(id, res)) return;
  if (!/^[0-9a-f-]{36}$/i.test(platformId)) {
    res.status(400).json({ ok: false, error: 'That site is not on this trip.' });
    return;
  }
  if (searching.has(id)) {
    res.json({ ok: true, status: 'running' });
    return;
  }
  searching.add(id);
  try {
    const state = await loadTrips();
    const trip = state.trips.find((t) => t.id === id);
    const platform = trip?.platforms?.find((p) => p.id === platformId);
    if (!trip || !platform) {
      res.status(404).json({ ok: false, error: 'That site is not on this trip.' });
      return;
    }
    if (!trip.polygons?.length) {
      res.status(400).json({ ok: false, error: 'Draw at least one area on the map.' });
      return;
    }
    await updateTrips((next) => {
      const row = next.trips.find((t) => t.id === id);
      if (!row) return;
      row.researchStatus = 'running';
      row.researchError = null;
      row.researchMessage = `Searching ${platform.name}…`;
    });
    res.json({ ok: true, status: 'running' });
    await searchOneTripPlatform(id, platformId);
  } catch (e) {
    console.warn('[trips] site search', e?.message || e);
    if (!res.headersSent) res.status(500).json({ ok: false, error: 'Could not search that site.' });
  } finally {
    searching.delete(id);
  }
});

router.post('/:id/skip', async (req, res) => {
  if (badId(req.params.id, res)) return;
  try {
    const event = req.body?.event;
    if (!event || typeof event !== 'object') {
      res.status(400).json({ ok: false, error: 'That event is gone.' });
      return;
    }
    const result = await skipTripEvent(req.params.id, event);
    res.status(result.ok ? 200 : 404).json(result);
  } catch (e) {
    console.warn('[trips] skip', e?.message || e);
    res.status(500).json({ ok: false, error: 'Could not skip that event.' });
  }
});

router.post('/:id/unskip', async (req, res) => {
  if (badId(req.params.id, res)) return;
  try {
    const result = await unskipTripEvent(req.params.id, req.body?.id);
    res.status(result.ok ? 200 : 404).json(result);
  } catch (e) {
    console.warn('[trips] unskip', e?.message || e);
    res.status(500).json({ ok: false, error: 'Could not restore that event.' });
  }
});

router.post('/:id/events', async (req, res) => {
  if (badId(req.params.id, res)) return;
  try {
    const events = Array.isArray(req.body?.events)
      ? req.body.events
      : req.body?.event
        ? [req.body.event]
        : [];
    const result = await upsertTripEvents(req.params.id, events);
    res.status(result.ok ? 200 : 400).json(result);
  } catch (e) {
    console.warn('[trips] add events', e?.message || e);
    res.status(500).json({ ok: false, error: 'Could not save those events.' });
  }
});

router.patch('/:id/whatsapp-scrape', async (req, res) => {
  if (badId(req.params.id, res)) return;
  try {
    const result = await setTripWhatsappScrape(req.params.id, req.body || {});
    res.status(result.ok ? 200 : 400).json(result);
  } catch (e) {
    console.warn('[trips] whatsapp-scrape', e?.message || e);
    res.status(500).json({ ok: false, error: 'Could not update the WhatsApp checkpoint.' });
  }
});

// Read-only city memory summary (LAN open, cloud behind dashboard auth gate).
router.get('/:id/city-memory', async (req, res) => {
  if (badId(req.params.id, res)) return;
  try {
    const state = await loadTrips();
    const trip = state.trips.find((t) => t.id === req.params.id);
    if (!trip) {
      res.status(404).json({ ok: false, error: 'That trip is gone.' });
      return;
    }
    const mem = await loadCityMemoryForTrip(trip);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      ok: true,
      slug: citySlugForTrip(trip),
      hasMemory: Boolean(mem),
      activeHandles: mem?.instagramWatchlist?.active?.length || 0,
      collabHandles: mem?.instagramWatchlist?.collabDiscovered?.length || 0,
      skippedHandles: mem?.instagramWatchlist?.skipOnInstagram?.length || 0,
      fallbackCalendars: mem?.fallbackCalendars?.length || 0,
      coveredAreas: Array.isArray(mem?.coveredAreas) ? mem.coveredAreas : [],
      lastVerifiedAt: mem?.lastVerifiedAt || null,
    });
  } catch (e) {
    console.warn('[trips] city-memory', e?.message || e);
    res.status(500).json({ ok: false, error: 'Could not load city memory.' });
  }
});

// Budget-capped Instagram flyer scan (<= $0.35 Apify Free credit + $0 free vision; auto-stops after trip.startDate).
// Auth tier: LAN open, cloud gated behind existing dashboard basic auth / trusted device gate.
router.post('/:id/instagram', async (req, res) => {
  const id = req.params.id;
  if (badId(id, res)) return;
  if (searching.has(id)) {
    res.json({ ok: true, status: 'running' });
    return;
  }
  searching.add(id);
  try {
    const state = await loadTrips();
    const trip = state.trips.find((t) => t.id === id);
    if (!trip) {
      res.status(404).json({ ok: false, error: 'That trip is gone.' });
      return;
    }
    if (trip.status === 'ended') {
      res.status(400).json({ ok: false, error: 'That trip is already over.' });
      return;
    }
    if (!trip.polygons?.length) {
      res.status(400).json({ ok: false, error: 'Draw at least one area on the map.' });
      return;
    }
    const force = req.body?.force === true;
    const stopAfter = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.stopAfter || ''))
      ? String(req.body.stopAfter)
      : undefined;
    await updateTrips((next) => {
      const row = next.trips.find((t) => t.id === id);
      if (!row) return;
      row.researchStatus = 'running';
      row.researchError = null;
      row.researchMessage = `Scanning ${row.city || row.place} Instagram flyers…`;
    });
    res.json({ ok: true, status: 'running' });
    await searchTripInstagram(id, { force, stopAfter });
  } catch (e) {
    console.warn('[trips] instagram', e?.message || e);
    if (!res.headersSent) res.status(500).json({ ok: false, error: 'Could not start Instagram scan.' });
  } finally {
    searching.delete(id);
  }
});

router.post('/:id/search', async (req, res) => {
  const id = req.params.id;
  if (badId(id, res)) return;
  if (searching.has(id)) {
    res.json({ ok: true, status: 'running' });
    return;
  }
  searching.add(id);
  try {
    const state = await loadTrips();
    const trip = state.trips.find((t) => t.id === id);
    if (!trip) {
      res.status(404).json({ ok: false, error: 'That trip is gone.' });
      return;
    }
    if (trip.status === 'ended') {
      res.status(400).json({ ok: false, error: 'That trip is already over.' });
      return;
    }
    if (!trip.polygons?.length) {
      res.status(400).json({ ok: false, error: 'Draw at least one area on the map.' });
      return;
    }
    await updateTrips((next) => {
      const row = next.trips.find((t) => t.id === id);
      if (!row) return;
      row.researchStatus = 'running';
      row.researchError = null;
      row.researchMessage = `Finding event sites people use in ${row.city || row.place}…`;
    });
    res.json({ ok: true, status: 'running' });
    await searchTripEvents(id);
  } catch (e) {
    console.warn('[trips] search', e?.message || e);
    if (!res.headersSent) res.status(500).json({ ok: false, error: 'Could not start the search.' });
  } finally {
    searching.delete(id);
  }
});

export default router;
