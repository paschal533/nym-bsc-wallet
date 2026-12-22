import { parentPort } from 'node:worker_threads';
import { meterSource } from '../src/meter.js';
import { serveRoute, type MixModule } from '../src/route.js';

const port = parentPort!;
// Keep the SDK's chatter off the terminal. The meter still collects its last lines for errors.
console.log = console.warn = console.error = () => {};
// Count bytes from before the SDK loads. In Node the SDK runs its WASM right here, in this thread.
Object.assign(globalThis, { reportMeter: (meter: unknown) => port.postMessage({ meter }) });
(0, eval)(meterSource('globalThis.reportMeter'));
const mix = (await import('@nymproject/mix-fetch')) as unknown as MixModule;
serveRoute({ post: (m) => port.postMessage(m), onMessage: (f) => port.on('message', f) }, mix);
