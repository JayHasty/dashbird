import { Router } from 'express';
import { anthropicApiKey, anthropicChat, anthropicModel } from '../lib/anthropic-chat.js';

const router = Router();
router.use(requireJsonBody);

router.get('/health', (_req, res) => {
  res.json({
    ok: true,
    provider: 'anthropic',
    configured: Boolean(anthropicApiKey()),
    model: anthropicModel(),
  });
});

router.post('/chat/completions', async (req, res) => {
  if (!anthropicApiKey()) {
    res.status(503).json({ ok: false, error: 'anthropic_not_configured' });
    return;
  }
  const body = req.body || {};
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    res.status(400).json({ ok: false, error: 'messages_required' });
    return;
  }

  try {
    const maxTokens =
      body.max_tokens != null
        ? body.max_tokens
        : Number(process.env.OPENROUTER_MAX_TOKENS) || 4096;
    const chat = await anthropicChat(process.env, body.messages, {
      maxTokens,
      temperature: body.temperature,
    });
    if (!chat.ok) {
      const status = chat.error === 'anthropic_not_configured' ? 503 : 502;
      res.status(status).json({ ok: false, error: chat.error, detail: chat.detail });
      return;
    }
    res.json({
      ok: true,
      model: chat.model,
      choices: [{ message: { role: 'assistant', content: chat.content } }],
    });
  } catch (e) {
    res.status(502).json({ ok: false, error: String(e?.message || e) });
  }
});

function requireJsonBody(req, _res, next) {
  // src/server.js already has express.json use for most routes; this keeps
  // this module robust if it is mounted in isolation in the future.
  if (typeof req.body === 'undefined') req.body = {};
  next();
}

export default router;
