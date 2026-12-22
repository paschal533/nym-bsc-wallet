import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { servePage } from '../src/localserver.js';

/** Serve the built pages on this computer, open one in the default browser, and pass on its posts. */
export const openPage = async <T>(page: string, onDone: (body: T & { error?: string }) => void): Promise<void> => {
  const root = fileURLToPath(new URL('../dist', import.meta.url));
  const { origin } = await servePage(root, (path, body) => {
    if (path === '/say') console.log((body as { line: string }).line);
    if (path === '/done') onDone(body as T & { error?: string });
  });
  const url = `${origin}/${page}`;
  console.log(`Opening ${url}\nIf no tab opens, paste that address into Chrome or Edge. Keep the tab in front.\n`);
  const [cmd, args]: [string, string[]] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  if (process.env.NO_OPEN !== '1') spawn(cmd, args, { stdio: 'ignore' }).on('error', () => {});
};
