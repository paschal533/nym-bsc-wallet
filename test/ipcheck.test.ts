import { describe, expect, it } from 'vitest';
import { REDACTED_IP } from '../src/config.js';
import { checkSourceIp, judge, parseIp, redact } from '../src/ipcheck.js';

const echo = (ip: string) => async () => new Response(`${ip}\n`, { status: 200 });

describe('source IP check', () => {
  it('accepts only a bare IP body', () => {
    expect(parseIp(' 198.51.100.4\n')).toBe('198.51.100.4');
    expect(parseIp('2001:db8::1')).toBe('2001:db8::1');
    expect(parseIp('<html>198.51.100.4</html>')).toBeUndefined();
    expect(parseIp('256.1.1.1')).toBeUndefined();
    expect(parseIp('not an ip')).toBeUndefined();
    expect(parseIp('::::')).toBeUndefined();
  });

  it('passes when the mixnet IP differs from the direct IP', async () => {
    const r = await checkSourceIp(echo('198.51.100.9'), echo('192.0.2.50'), ['https://a.test', 'https://b.test']);
    expect(r.verdict).toBe('PASS');
  });

  it('fails when the mixnet IP equals the direct IP (a bypass)', async () => {
    const r = await checkSourceIp(echo('192.0.2.50'), echo('192.0.2.50'), ['https://a.test']);
    expect(r.verdict).toBe('FAIL');
  });

  it('is inconclusive when one side has no valid IP', () => {
    expect(judge([{ url: 'x', error: 'timeout' }], [{ url: 'x', ip: '192.0.2.1' }]).verdict).toBe('INCONCLUSIVE');
  });

  it('redacts the direct IP before publishing', async () => {
    const r = redact(await checkSourceIp(echo('198.51.100.9'), echo('192.0.2.50'), ['https://a.test']));
    expect(r.direct[0].ip).toBe(REDACTED_IP);
    expect(JSON.stringify(r)).not.toContain('192.0.2.50');
    expect(r.mixnet[0].ip).toBe('198.51.100.9');
  });
});
