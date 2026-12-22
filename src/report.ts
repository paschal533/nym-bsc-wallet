import { median, type FlowLog } from './flowlog.js';
import type { IpCheckResult } from './ipcheck.js';
import type { SocketSeen } from './leakguard.js';

export interface ReportInput {
  app: string;
  node: string;
  tunnelReadyMs?: number;
  /** Nym's cover traffic setting for this run. Off is faster and weaker, so the report always says which. */
  coverTraffic: boolean;
  flows: FlowLog;
  ip?: IpCheckResult;
  leaks?: SocketSeen[];
  socketsSeen?: number;
  chainId?: number;
}

const ms = (n?: number) => (n === undefined ? 'n/a' : `${Math.round(n)} ms`);

/** First cut of the routing report, built only from what the run recorded. */
export const renderReport = (r: ReportInput): string => {
  const lines: string[] = [];
  lines.push(`# Routing report (spike)`, '', `- App: ${r.app}`, `- Node: ${r.node}`, `- Chain id: ${r.chainId ?? 'n/a'}`, `- Tunnel ready: ${ms(r.tunnelReadyMs)}`,
    `- Cover traffic: ${r.coverTraffic ? 'on (Nym default)' : 'OFF. Someone watching both ends of the mixnet can match timing more easily, and the times below are faster than with it on.'}`, '');
  lines.push('## Flows', '', '| Flow | Route | Host | Calls | OK | Median |', '|---|---|---|---|---|---|');
  const groups = new Map<string, typeof r.flows.flows>();
  for (const f of r.flows.flows) {
    const key = `${f.label}|${f.via}|${f.host}`;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  for (const [key, fs] of groups) {
    const [label, via, host] = key.split('|');
    lines.push(`| ${label} | ${via} | ${host} | ${fs.length} | ${fs.filter((f) => f.ok).length} | ${ms(median(fs.map((f) => f.ms)))} |`);
  }
  lines.push('');
  if (r.ip) {
    lines.push('## Source IP', '', `Verdict: **${r.ip.verdict}** (${r.ip.reason})`, '');
    for (const x of r.ip.mixnet) lines.push(`- mixnet ${x.url}: ${x.ip ?? x.error}`);
    for (const x of r.ip.direct) lines.push(`- direct ${x.url}: ${x.ip ?? x.error}`);
    lines.push('');
  }
  if (r.leaks) {
    lines.push('## Bypass check (Node diagnostics channels)', '', `Sockets seen: ${r.socketsSeen ?? 0}. Outside the allowlist: ${r.leaks.length}.`, '');
    for (const l of r.leaks) lines.push(`- LEAK ${l.source} ${l.host}${l.port ? `:${l.port}` : ''}${l.failed ? ` (attempt failed: ${l.failed})` : ''}`);
    lines.push('');
  }
  return lines.join('\n');
};
