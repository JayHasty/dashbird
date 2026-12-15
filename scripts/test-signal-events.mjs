/**
 * Signal group message shaping. No network.
 */
import assert from 'node:assert/strict';
import {
  extractSignalInbound,
  signalGroupAllowed,
  signalGroupKey,
  signalGroupTitle,
  signalMessageWorthParsing,
} from '../src/lib/events-finder-signal-message.js';

const groupId = 'abcDEF+/groupid==';
const payload = {
  account: '+15551212',
  envelope: {
    sourceName: 'Avery',
    timestamp: 1700000000000,
    dataMessage: {
      timestamp: 1700000000001,
      message: 'Friday 8pm at The Lot — https://luma.com/neon',
      groupInfo: { groupId, type: 'DELIVER' },
      attachments: [
        { id: 'flyer1', contentType: 'image/jpeg', width: 800, height: 1200 },
      ],
    },
  },
};

const inbound = extractSignalInbound(payload);
assert.equal(inbound.groupId, groupId);
assert.equal(inbound.sender, 'Avery');
assert.equal(inbound.timestamp, 1700000000001);
assert.equal(inbound.attachments[0].id, 'flyer1');
assert.equal(signalMessageWorthParsing(inbound), true);
assert.equal(signalGroupAllowed(groupId, [groupId]), true);
assert.equal(signalGroupAllowed(groupId, ['other']), false);
assert.equal(signalGroupKey(`${groupId}==`), signalGroupKey(groupId));

assert.equal(extractSignalInbound({ envelope: { receiptMessage: { isDelivery: true } } }), null);
assert.equal(
  extractSignalInbound({
    envelope: {
      dataMessage: { message: 'just us', timestamp: 1 },
    },
  }),
  null,
);
assert.equal(signalMessageWorthParsing({ text: 'lol', attachments: [] }), false);
assert.equal(
  signalMessageWorthParsing({
    text: 'ok',
    attachments: [{ contentType: 'image/png', width: 40, height: 40 }],
  }),
  false,
);
assert.equal(signalMessageWorthParsing({ text: 'Saturday market on Telegraph', attachments: [] }), true);

const title = Buffer.concat([
  Buffer.from([0x12, 12]),
  Buffer.from('Friday Night'),
  Buffer.from([0x22, 0x00]),
]);
assert.equal(signalGroupTitle(title), 'Friday Night');
assert.equal(signalGroupTitle(Buffer.from([0x0a, 0x02, 0x68, 0x69])), '');

console.log('test-signal-events: ok');
