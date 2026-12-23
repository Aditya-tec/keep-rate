import { describe, expect, it } from 'vitest';
import { CANARIES, CANARY, findCanaries, makeClaudeHome } from '../src/index';

describe('canaries', () => {
  it('are unique and distinctive', () => {
    expect(new Set(CANARIES).size).toBe(CANARIES.length);
    for (const c of CANARIES) expect(c.length).toBeGreaterThanOrEqual(8);
  });

  it('look like the real token shapes', () => {
    expect(CANARY.awsKey).toMatch(/^AKIA[A-Z0-9]{16}$/);
    expect(CANARY.githubToken).toMatch(/^ghp_[A-Za-z0-9]{36}$/);
    expect(CANARY.anthropicKey).toMatch(/^sk-ant-/);
  });

  it('are found raw, JSON-escaped, URL-encoded, lowercased and in bytes', () => {
    const path = CANARY.windowsHomePath;
    for (const text of [
      `x ${path} y`,
      JSON.stringify({ path }),
      `https://x.invalid/?p=${encodeURIComponent(path)}`,
      path.replaceAll('\\', '/'),
      path.toLowerCase(),
    ]) {
      expect(findCanaries(text), text).toContain(path);
    }
    expect(findCanaries(new TextEncoder().encode(CANARY.email))).toContain(CANARY.email);
  });

  it('ignores clean text', () => {
    expect(findCanaries('grill-me used 12 times; pdf-wizard unused (≈86 tokens)')).toEqual([]);
  });

  it('privacy-canaries plants every one of them', async () => {
    const home = await makeClaudeHome('privacy-canaries');
    try {
      expect([...home.canaries].sort()).toEqual([...CANARIES].sort());
    } finally {
      await home.cleanup();
    }
  });
});
