import { experimental_readRawConfig } from 'wrangler';
import { describe, expect, it } from 'vitest';

// Worker Previews (the preview builds for branches) don't inherit `vars`: they get only what's
// under `previews`. A setting missing there breaks the preview but not production or local
// development, so check here that the two lists match.
describe('wrangler.jsonc', () => {
  it('gives preview builds the same settings as production', () => {
    const { rawConfig } = experimental_readRawConfig({ config: 'wrangler.jsonc' });

    expect(rawConfig.previews?.vars).toEqual(rawConfig.vars);
  });
});
