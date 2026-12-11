import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

for (const asset of ['onboarding-horizon.webp', 'onboarding-moon.webp']) {
  test(`${asset} contains WebP image data`, async () => {
    const image = await readFile(new URL(`../src/assets/${asset}`, import.meta.url));
    assert.ok(image.length > 20, `${asset} has no image payload`);
    assert.equal(image.toString('ascii', 0, 4), 'RIFF');
    assert.equal(image.toString('ascii', 8, 12), 'WEBP');
    assert.equal(image.readUInt32LE(4) + 8, image.length, `${asset} has an incomplete RIFF container`);
  });
}
