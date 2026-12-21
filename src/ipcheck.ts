import { REDACTED_IP } from './config.js';
import type { FetchFn } from './transport.js';

export interface IpReading { url: string; ip?: string; error?: string }
export interface IpCheckResult {
  mixnet: IpReading[];
  direct: IpReading[];
  verdict: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  reason: string;
}

/** Accept a body only if, trimmed, it is exactly one IPv4 or IPv6 address. */
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const isIpv6 = (t: string): boolean => {
  if (!t.includes(':') || !/^[0-9a-fA-F:.]+$/.test(t)) return false;
  try {
    new URL(`http://[${t}]/`);
    return true;
  } catch {
    return false;
  }
};

/** Works in the browser and in Node (no node:net). */
export const parseIp = (body: string): string | undefined => {
  const t = body.trim();
  if (t.length > 45) return undefined;
  return IPV4.test(t) || isIpv6(t) ? t : undefined;
};

const read = async (fetchFn: FetchFn, url: string): Promise<IpReading> => {
  try {
    const res = await fetchFn(url, { headers: { Accept: 'text/plain' } });
    const ip = parseIp(await res.text());
    return ip ? { url, ip } : { url, error: `not an IP (HTTP ${res.status})` };
  } catch (e) {
    return { url, error: e instanceof Error ? e.message : String(e) };
  }
};

/** PASS when every IP seen through the mixnet differs from every IP seen directly. */
export const judge = (mixnet: IpReading[], direct: IpReading[]): Pick<IpCheckResult, 'verdict' | 'reason'> => {
  const m = new Set(mixnet.flatMap((r) => (r.ip ? [r.ip] : [])));
  const d = new Set(direct.flatMap((r) => (r.ip ? [r.ip] : [])));
  if (m.size === 0 || d.size === 0) return { verdict: 'INCONCLUSIVE', reason: 'no valid IP from one side' };
  const overlap = [...m].filter((ip) => d.has(ip));
  if (overlap.length) return { verdict: 'FAIL', reason: 'mixnet IP equals direct IP' };
  return { verdict: 'PASS', reason: `${m.size} mixnet IP(s), none equal to the direct IP` };
};

export const checkSourceIp = async (mixFetch: FetchFn, directFetch: FetchFn, urls: readonly string[]): Promise<IpCheckResult> => {
  const mixnet = [];
  for (const u of urls) mixnet.push(await read(mixFetch, u));
  const direct = [];
  for (const u of urls) direct.push(await read(directFetch, u));
  return { mixnet, direct, ...judge(mixnet, direct) };
};

/** Replace every direct IP with the documentation address before the result is published. */
export const redact = (r: IpCheckResult): IpCheckResult => ({
  ...r,
  direct: r.direct.map((x) => (x.ip ? { ...x, ip: REDACTED_IP } : x)),
});
