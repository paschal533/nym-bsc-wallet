/**
 * npm run accounts: opens the wallet page and goes through its four throwaway accounts twice, by
 * itself, and times each opening. npm run accounts:costs also measures idle routes. BSC testnet reads only. Nothing is sent on chain.
 * npm run wallet: the same page, for you to click through. Stop it with Ctrl+C.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { renderWalk, type WalkResult } from '../src/walk.js';
import { openPage } from './open-page.js';

const byHand = process.argv.includes('--by-hand');
await openPage<{ result?: WalkResult; agent?: string }>(byHand ? 'index.html' : `index.html?walk${process.argv.includes('--costs') ? '&costs' : ''}`, (b) => {
  void (async () => {
    if (!b.result) { console.error(`The page stopped: ${b.error}`); process.exit(1); }
    const md = renderWalk(b.result, `${b.agent} on ${process.platform}`);
    await mkdir('report', { recursive: true });
    await writeFile('report/accounts.md', md);
    console.log(`\n${md}\nSaved to report/accounts.md`);
    process.exit(b.result.pass ? 0 : 1);
  })();
});
