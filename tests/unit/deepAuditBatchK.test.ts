// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isPublicAddress } from '../../src/main/workbench/network/publicHttp';
import { httpFailure } from '../../src/main/workbench/providers/providerHttpFailure';

describe('Batch K fixes', () => {
  it('blocks expanded IPv6 Teredo and documentation literals via BlockList', () => {
    expect(isPublicAddress('2001:0000::1')).toBe(false);
    expect(isPublicAddress('2001:0db8::1')).toBe(false);
    expect(isPublicAddress('2001:0DB8:85a3::1')).toBe(false);
    expect(isPublicAddress('2002:7f00:0001::1')).toBe(false);
    expect(isPublicAddress('2001:0002::1')).toBe(false);
    expect(isPublicAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(true);
  });

  it('keeps httpFailure code and message aligned when a non-protocol status carries a signature', async () => {
    const response = new Response(JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'maximum context length exceeded' } }), {
      status: 429, headers: { 'content-type': 'application/json' },
    });
    const failure = await httpFailure(response);
    expect(failure.code).toBe('http-429');
    expect(failure.kind).toBe('rate-limit');
    expect(failure.message).toContain('HTTP 429');
  });
});
