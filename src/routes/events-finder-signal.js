/**
 * Signal device link + group picker for event intake.
 */
import express, { Router } from 'express';
import {
  loadSignalGroupIds,
  saveSignalGroupIds,
  signalAccountId,
  signalCliUrl,
  signalEventsEnabled,
  signalGroupKey,
  signalGroupsFromStore,
  signalLinkQrPng,
  signalLinkedAccount,
} from '../lib/events-finder-signal.js';

const router = Router();
router.use(express.json({ limit: '32kb' }));

/**
 * GET /api/events-finder/signal/status
 */
router.get('/status', async (_req, res) => {
  const enabled = signalEventsEnabled();
  /** @type {{ ok: boolean, enabled: boolean, cliReachable: boolean, linked: boolean, accountHint: string | null, groups: object[], selectedGroupIds: string[], error?: string }} */
  const body = {
    ok: true,
    enabled,
    cliReachable: false,
    linked: false,
    accountHint: null,
    groups: [],
    selectedGroupIds: loadSignalGroupIds(),
  };
  if (!enabled) {
    res.json(body);
    return;
  }
  try {
    const linked = await signalLinkedAccount();
    body.cliReachable = true;
    body.linked = Boolean(linked.id);
    if (linked.id) {
      const digits = linked.id.replace(/\D/g, '');
      body.accountHint = digits.length >= 4 ? `···${digits.slice(-4)}` : 'linked';
      const groups = signalGroupsFromStore();
      const selected = new Set(body.selectedGroupIds.map(signalGroupKey));
      body.groups = groups.map((group) => ({
        id: group.id,
        name: group.name,
        selected: selected.has(signalGroupKey(group.id)) || selected.has(signalGroupKey(group.internalId)),
      }));
    }
  } catch (e) {
    body.ok = false;
    body.error = String(e?.message || e).slice(0, 200);
  }
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(body);
});

/**
 * GET /api/events-finder/signal/qr.png
 * Starts a one-minute device link. Do not call this on a timer.
 */
router.get('/qr.png', async (req, res) => {
  if (!signalEventsEnabled()) {
    res.status(409).json({ error: 'disabled' });
    return;
  }
  try {
    const linked = await signalLinkedAccount();
    if (linked.id && req.query.force !== '1') {
      res.status(409).json({ error: 'already_linked', account: signalAccountId(linked.accounts[0]) ? 'linked' : null });
      return;
    }
    const png = await signalLinkQrPng();
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.send(png);
  } catch (e) {
    res.status(502).json({
      error: 'qr_failed',
      detail: String(e?.message || e).slice(0, 200),
      cli: signalCliUrl(),
    });
  }
});

/**
 * POST /api/events-finder/signal/groups
 * Body: { groupIds: string[] }
 */
router.post('/groups', (req, res) => {
  const ids = Array.isArray(req.body?.groupIds) ? req.body.groupIds : null;
  if (!ids) {
    res.status(400).json({ error: 'groupIds_required' });
    return;
  }
  const saved = saveSignalGroupIds(ids.map((id) => String(id || '').trim()).filter((id) => id.length >= 8 && id.length <= 200));
  res.json({ ok: true, groupIds: saved });
});

export default router;
