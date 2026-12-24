// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

async function headersFor(nodeEnv: string): Promise<Record<string, string>> {
  vi.resetModules();
  vi.stubEnv('NODE_ENV', nodeEnv);
  const { default: config } = await import('../next.config');
  const rules = (await config.headers?.()) ?? [];
  expect(rules.map(rule => rule.source)).toEqual(['/:path*']);
  return Object.fromEntries(rules[0].headers.map(({ key, value }) => [key, value]));
}

afterEach(() => { vi.unstubAllEnvs(); });

describe('next.config security headers', () => {
  it('protects every production response', async () => {
    expect(await headersFor('production')).toEqual({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Content-Security-Policy': "frame-ancestors 'none'",
      'X-Frame-Options': 'DENY',
    });
  });
  it('allows framing in development, where Firebase Studio previews the app in an iframe', async () => {
    const headers = await headersFor('development');
    expect(headers).not.toHaveProperty('X-Frame-Options');
    expect(headers).not.toHaveProperty('Content-Security-Policy');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
  });
  it('does not advertise the framework', async () => {
    const { default: config } = await import('../next.config');
    expect(config.poweredByHeader).toBe(false);
  });
});
