/** npm run linkability: plays an RPC provider against five wallet designs. Offline, a model, about half a minute. */
import { mkdir, writeFile } from 'node:fs/promises';
import { measure } from '../src/linkability.js';
import { BEHAVIOURS, seeded, simulate, WORLD, type World } from '../src/simulate.js';

const pct = (x: number) => `${(100 * x).toFixed(x < 0.1 ? 1 : 0)}%`;
const TRIALS = 5;
const crowds: Array<[string, World]> = [
  ['Everyone keeps the wallet open for the whole hour', WORLD],
  ['Everyone opens the wallet for 10 minutes of the hour', { ...WORLD, sessionMs: 600_000 }],
];
const out = ['# Linkability score (model)', '', `How often an RPC provider picks a right sibling account. ${WORLD.people} people with ${WORLD.accountsEach} accounts each, ${WORLD.exits} exits, ${TRIALS} trials. This is a simulation, not a measurement of Nym.`];
for (const [title, world] of crowds) {
  out.push('', `## ${title}`, '', '| Wallet | Strongest attacker | Its score | Every attacker |', '|---|---|---|---|');
  let chance = 0;
  for (const b of BEHAVIOURS) {
    const total = new Map<string, { right: number; n: number }>();
    for (let s = 0; s < TRIALS; s++) {
      const random = seeded(1000 + s);
      const { log, owner } = simulate(b, world, random);
      const m = measure(log, owner, random);
      chance = m.chance;
      for (const x of m.scores) { const t = total.get(x.attacker) ?? { right: 0, n: 0 }; total.set(x.attacker, { right: t.right + x.right, n: t.n + x.accounts }); }
    }
    const rows = [...total].map(([k, v]) => [k, v.right / v.n] as const).sort((x, y) => y[1] - x[1]);
    out.push(`| ${b.name} | ${rows[0][0]} | **${pct(rows[0][1])}** | ${rows.map(([k, v]) => `${k} ${pct(v)}`).join(', ')} |`);
  }
  out.push('', `Pure chance is ${pct(chance)}.`);
}
const md = out.join('\n') + '\n';
await mkdir('report', { recursive: true });
await writeFile('report/linkability.md', md);
console.log(md);
