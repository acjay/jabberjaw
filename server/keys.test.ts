import { describe, expect, it } from 'vitest';
import { describeKey } from './keys.ts';

describe('describeKey', () => {
  it('says when the key is missing or empty', () => {
    expect(describeKey(undefined)).toBe("isn't set for this deployment");
    expect(describeKey('')).toBe('is set, but empty');
    expect(describeKey(' \n')).toBe('is set, but empty');
  });

  it('describes an API key by its length, without showing it', () => {
    const key = 'sk-ant-api03-' + 'x'.repeat(20);
    const description = describeKey(key);

    expect(description).toBe('looks like an API key, 33 characters long');
    expect(description).not.toContain('x');
  });

  it('notices stray whitespace and keys of the wrong kind', () => {
    expect(describeKey(' sk-ant-api03-abc\n')).toBe(
      'has spaces or line breaks around it (ignored), and looks like an API key, 16 characters long',
    );
    expect(describeKey('sk-ant-oat01-abc')).toBe(`doesn't look like an API key (those start with "sk-ant-api")`);
  });
});
