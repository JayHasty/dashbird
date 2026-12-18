import express, { Router } from 'express';
import { freeModelChat, freeModelConfigured, freeModelChain } from '../lib/free-model-chat.js';

const router = Router();
router.use(express.json({ limit: '2mb' }));

router.get('/health', (_req, res) => {
  res.json({
    ok: true,
    provider: 'openrouter-free',
    configured: freeModelConfigured(),
    model: freeModelChain([])[0],
    fallback: freeModelChain([])[1] || null,
  });
});

router.post('/chat/completions', async (req, res) => {
  if (!freeModelConfigured()) {
    res.status(503).json({ ok: false, error: 'openrouter_not_configured' });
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
    const chat = await freeModelChat(process.env, body.messages, {
      maxTokens,
      temperature: body.temperature,
    });
    if (!chat.ok) {
      const status = chat.error === 'openrouter_not_configured'
        ? 503
        : chat.error === 'openrouter_http_429'
          ? 429
          : 502;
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

export default router;
