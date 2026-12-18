import { describe, expect, it } from 'vitest';
import { buildChannelColorScale } from './channel_color_scale.ts';

const options = {
  kind: 'numeric',
  scale: undefined,
  format: undefined,
  fallback: 'var(--chakra-colors-bg-muted)',
  colorMode: 'light',
} as const;

describe('buildChannelColorScale', () => {
  it('ramps over 64-bit integer readings as over numbers', () => {
    const numbers = buildChannelColorScale({ ...options, readings: [1, 3, 6] });
    const bigints = buildChannelColorScale({ ...options, readings: [1n, 3n, 6n] });
    expect([1n, 3n, 6n].map(bigints.apply)).toEqual([1, 3, 6].map(numbers.apply));
  });

  it('bins 64-bit integer readings against an authored threshold domain', () => {
    const scale = buildChannelColorScale({
      ...options,
      readings: [5n, 50n, 500n],
      scale: { type: 'threshold', domain: [10, 100], range: ['#00f', '#0f0', '#f00'] },
    });
    expect([5n, 50n, 500n].map(scale.apply)).toEqual(['#00f', '#0f0', '#f00']);
  });
});
