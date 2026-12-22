/** What one route's tunnel has used and touched so far. Measured inside the tunnel's own worker. */
export interface Meter {
  /** WebSocket payload bytes to and from the entry gateway. TLS and TCP overhead comes on top. */
  sent: number;
  received: number;
  /** Size of the tunnel's WASM memory. */
  wasmBytes: number;
  /** Hosts it opened a WebSocket to: the entry gateway. */
  gateways: string[];
  /** The exit the SDK last connected to, read from its own log. A node key, not an IP. */
  exit?: string;
  /** Anything the page's security policy refused inside the tunnel's worker. */
  blocked: string[];
  /** The SDK's own last log lines, for working out what went wrong. */
  log: string[];
  /** The SDK's first name lookup and connection lines, with ms since the worker started. Debug only. */
  trail: Array<{ ms: number; line: string }>;
}

export const emptyMeter = (): Meter => ({ sent: 0, received: 0, wasmBytes: 0, gateways: [], blocked: [], log: [], trail: [] });

/**
 * Source text that runs before the Nym SDK in the worker that holds the tunnel. It counts bytes
 * and reports them through `report`, an expression that yields a function taking a Meter. It
 * changes nothing the SDK sends. It is text, not a function, so a bundler cannot rewrite it into
 * something that only works inside the bundle.
 */
export const meterSource = (report: string): string => `(() => {
  const m = { sent: 0, received: 0, wasmBytes: 0, gateways: [], blocked: [], log: [], trail: [] };
  const born = performance.now();
  const report = ${report};
  const size = (d) => typeof d === 'string' ? d.length : d && (d.byteLength ?? d.size) || 0;
  let memory;
  const keep = (x) => { const e = x && (x.instance ?? x).exports; if (e && e.memory) memory = e.memory; return x; };
  for (const k of ['instantiate', 'instantiateStreaming']) {
    const f = WebAssembly[k];
    if (f) WebAssembly[k] = (...a) => f.apply(WebAssembly, a).then(keep);
  }
  const Native = globalThis.WebSocket;
  const send = Native.prototype.send;
  Native.prototype.send = function (d) { m.sent += size(d); return send.call(this, d); };
  globalThis.WebSocket = new Proxy(Native, { construct(T, a) {
    const ws = new T(...a);
    try { const h = new URL(a[0]).host; if (!m.gateways.includes(h)) m.gateways.push(h); } catch {}
    ws.addEventListener('message', (e) => { m.received += size(e.data); });
    return ws;
  } });
  for (const k of ['log', 'warn', 'error']) {
    const f = console[k];
    console[k] = (...a) => {
      const line = a.map(String).join(' ');
      m.log.push(k + ': ' + line.slice(0, 300));
      if (m.log.length > 40) m.log.shift();
      if (/^\\[(dns|fetch)\\]/.test(line) && m.trail.length < 40) m.trail.push({ ms: performance.now() - born, line: line.slice(0, 200) });
      const to = /connecting to IPR [^\\s@]+@([1-9A-HJ-NP-Za-km-z]+)/.exec(line);
      if (to) { m.exit = to[1]; report(m); }
      f.apply(console, a);
    };
  }
  if (globalThis.addEventListener) globalThis.addEventListener('securitypolicyviolation', (e) => { m.blocked.push(e.effectiveDirective + ' ' + e.blockedURI); });
  const tick = setInterval(() => { m.wasmBytes = memory ? memory.buffer.byteLength : 0; report(m); }, 500);
  if (tick && tick.unref) tick.unref();
})();
`;
