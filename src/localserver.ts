import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { PAGE_CSP } from './csp.js';

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json' };

/**
 * Serves the built page on this computer only. The security policy goes out as a header, so it
 * also covers the workers. The two cross-origin headers let Chrome and Edge measure memory.
 * POSTs are taken only from the page itself.
 */
export const servePage = async (root: string, onPost: (path: string, body: unknown) => void): Promise<{ server: Server; url: string }> => {
  let origin = '';
  const server = createServer((req, res) => {
    void (async () => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      if (req.method === 'POST') {
        if (req.headers.origin !== origin) { res.writeHead(403).end(); return; }
        let text = '';
        for await (const c of req) { text += c; if (text.length > 1_000_000) { res.writeHead(413).end(); return; } }
        res.writeHead(204).end();
        onPost(path, JSON.parse(text));
        return;
      }
      const file = normalize(join(root, decodeURIComponent(path)));
      if (!file.startsWith(normalize(root) + sep)) { res.writeHead(404).end(); return; }
      const body = await readFile(file);
      res.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'content-security-policy': PAGE_CSP,
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-embedder-policy': 'require-corp',
        'cache-control': 'no-store',
      }).end(body);
    })().catch(() => { if (!res.headersSent) res.writeHead(404); res.end(); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  origin = `http://127.0.0.1:${port}`;
  return { server, url: `${origin}/routes.html` };
};
