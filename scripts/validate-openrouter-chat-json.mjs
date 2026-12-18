/**
 * Offline checks for OpenRouter status retry policy.
 * Run: node scripts/validate-openrouter-chat-json.mjs
 */
import assert from 'node:assert/strict';
import { openRouterShouldRetryStatus } from '../src/lib/openrouter-chat-json.js';
import {
  freeModelChain,
  freeModelShouldTryNext,
} from '../src/lib/free-model-chat.js';

assert.equal(openRouterShouldRetryStatus(403), true);
assert.equal(openRouterShouldRetryStatus(404), true);
assert.equal(openRouterShouldRetryStatus(402), true);
assert.equal(openRouterShouldRetryStatus(429), true);
assert.equal(openRouterShouldRetryStatus(500), true);
assert.equal(openRouterShouldRetryStatus(401), false);
assert.equal(openRouterShouldRetryStatus(200), false);

const textChain = freeModelChain([{ role: 'user', content: 'hello' }]);
assert.equal(textChain[0], 'google/gemma-4-31b-it:free');
assert.equal(textChain[1], 'nvidia/nemotron-3.5-lightning:free');
const visionChain = freeModelChain([{
  role: 'user',
  content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,aa' } }],
}]);
assert.equal(visionChain[0], 'google/gemma-4-31b-it:free');
assert.equal(visionChain[1], 'nvidia/nemotron-3.5-super-vl:free');
assert.equal(freeModelShouldTryNext('openrouter_http_401'), false);
assert.equal(freeModelShouldTryNext('openrouter_http_429'), true);
assert.equal(freeModelShouldTryNext('empty_completion'), true);

console.log('validate-openrouter-chat-json: ok');
