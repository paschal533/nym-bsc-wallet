import { disconnectMixTunnel, mixFetch, setupMixTunnel } from '@nymproject/mix-fetch';
import { meterSource } from '../src/meter.js';
import { serveRoute, type MixModule } from '../src/route.js';

// The SDK starts its own worker from a Blob and the tunnel lives in there. Put the byte counter in
// front of it. The channel name is the route's client id, so routes never read each other's counts.
const name = self.name;
const post = (m: unknown) => (self as unknown as { postMessage(m: unknown): void }).postMessage(m);
const channel = new BroadcastChannel(`meter-${name}`);
channel.onmessage = (e) => post({ meter: e.data });
const NativeBlob = self.Blob;
self.Blob = class extends NativeBlob {
  constructor(parts?: BlobPart[], opts?: BlobPropertyBag) {
    const script = opts?.type === 'application/javascript';
    super(script ? [meterSource(`((c) => (m) => c.postMessage(m))(new BroadcastChannel(${JSON.stringify(`meter-${name}`)}))`), ...(parts ?? [])] : parts, opts);
  }
};

serveRoute(
  { post: (m) => post(m), onMessage: (f) => self.addEventListener('message', (e) => f((e as MessageEvent).data)) },
  { setupMixTunnel, mixFetch, disconnectMixTunnel } as unknown as MixModule,
);
