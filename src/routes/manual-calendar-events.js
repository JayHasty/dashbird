/**
 * POST /api/manual-calendar-events — append one hand-entered event.
 * Body: { title, start, end?, venue?, city?, url? }
 *
 * Writes data/manual-calendar-events.json (the existing manual catalog) and
 * upserts that set into the Events Finder SQLite catalog.
 *
 * Auth: same as the rest of the dashboard. LAN is open. Cloud stays behind
 * the existing gate. This route is not auth-exempt.
 */
import { Router } from 'express';
import express from 'express';
import { appendManualCalendarEvent } from '../lib/manual-calendar-events.js';

const router = Router();
router.use(express.json({ limit: '32kb' }));

router.post('/', async (req, res) => {
  try {
    const result = await appendManualCalendarEvent(req.body || {});
    res.setHeader('Cache-Control', 'private, no-store');
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
});

export default router;
