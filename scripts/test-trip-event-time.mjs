/**
 * Trip event cards: start and stop times found in listing text.
 * Run: node scripts/test-trip-event-time.mjs
 */
import assert from 'node:assert/strict';
import { tripEventTextTime } from '../public/js/lib/trip-event-time.js';

assert.equal(
  tripEventTextTime({
    pageNotes: 'THE LAST SIGNAL - OPEN AIR at El Mex, 104 C. Pelayo, San Juan, Puerto Rico on Sun Dec 27 2026 at 05:00 pm to 11:00 pm',
  }),
  '5:00–11:00 PM',
);

assert.equal(
  tripEventTextTime({
    pageNotes: 'Thursday Sunset Yoga in Escambron at Escambron Beach on Thu, 08 May, 2025 at 06:00 pm to Thu, 28 Jan, 2027 at 06:30 pm',
  }),
  '6:00–6:30 PM',
);

assert.equal(
  tripEventTextTime({
    pageNotes: 'Live music party bus bar hopping on Mon, 12 Jan, 2026 at 06:00 pm to Tue, 29 Dec, 2026 at 12:00 am',
  }),
  '6:00 PM–12:00 AM',
);

assert.equal(
  tripEventTextTime({
    pageNotes: 'Coquito, Jewels &amp; Christmas Cheer on Mon, 21 Dec, 2026 at 10:00 am',
  }),
  '10:00 AM',
);

assert.equal(
  tripEventTextTime({
    pageNotes: 'El taller será MARTES, 22 de DICIEMBRE de 2026 de 10AM-2PM en el City Acultura en Hato Rey.',
  }),
  '10:00 AM–2:00 PM',
);

assert.equal(
  tripEventTextTime({
    description: "Check out Old San Juan's unique bar scene. Starting at 7 30 pm",
  }),
  '7:30 PM',
);

assert.equal(
  tripEventTextTime({
    description: 'Christmas break volunteer drop-in days: Mon–Fri 11:00 AM–5:00 PM; Sat 10:00 AM–3:00 PM (Saturdays need ≥10 volunteers).',
  }),
  'Mon–Fri 11:00 AM–5:00 PM; Sat 10:00 AM–3:00 PM',
);

assert.equal(
  tripEventTextTime({
    description: 'DJ Danny plays live on Christmas Day; the flyer gives no set time. The distillery bar and kitchen are open Thursday and Friday 12 to 6 PM and Saturday 12 to 8 PM.',
    pageNotes: 'DJ Danny plays live; the flyer gives no set time. Fri, Dec 25.',
  }),
  '',
);

assert.equal(
  tripEventTextTime({
    description: 'Hay karaoke todos los sábados en la noche. Pregunta en el bar a qué hora empieza.',
    pageNotes: 'Noche de karaoke todos los sábados en The Mar Azul.',
    blurb: 'Live music performances playing traditional music from 4 to 7 pm.',
  }),
  '',
);

assert.equal(tripEventTextTime({ pageNotes: 'Open until Sunday, December 20, 2026.' }), '');

console.log('trip event time tests passed');
