import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { DEFAULT_BACKGROUND_EFFECTS, normalizeBackgroundEffects, sameBackgroundEffects } from '../src/backgroundEffects';

test('old or invalid settings retain the original background', () => {
    assert.deepEqual(normalizeBackgroundEffects(undefined), DEFAULT_BACKGROUND_EFFECTS);
    assert.deepEqual(normalizeBackgroundEffects({ blur: '8', opacity: NaN, grayscale: 'true' }), DEFAULT_BACKGROUND_EFFECTS);
});

test('independent effects survive normalization and stay within limits', () => {
    assert.deepEqual(normalizeBackgroundEffects({ blur: 9, opacity: 45, grayscale: true }), { blur: 9, opacity: 45, grayscale: true });
    assert.deepEqual(normalizeBackgroundEffects({ blur: 50, opacity: -1, grayscale: true }), { blur: 20, opacity: 0, grayscale: true });
    assert.equal(sameBackgroundEffects({ blur: 9, opacity: 45, grayscale: true }, { blur: 9, opacity: 45, grayscale: false }), false);
});
