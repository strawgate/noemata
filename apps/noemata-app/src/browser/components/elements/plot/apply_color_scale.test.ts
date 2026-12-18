// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { categoricalColorValue } from '@noemata/frames/shared/blocks/runtime/categorical_palette.ts';
import { applyColorScale } from './apply_color_scale.ts';

describe('applyColorScale', () => {
  it('maps a categorical value to its zipped range colour', () => {
    // The seam the arc/hierarchy element relies on for a shared colour scale: an
    // explicit domain + range (from the coordinator) resolves each value to its
    // token colour by position, so a group reads the same colour as a sibling
    // plot drawing the same domain + range.
    const apply = applyColorScale({
      type: 'categorical',
      domain: ['fable', 'opus'],
      range: [categoricalColorValue(0), categoricalColorValue(1)],
    });

    expect(apply('fable')).toBe(categoricalColorValue(0));
    expect(apply('opus')).toBe(categoricalColorValue(1));
  });

  it('maps a 64-bit integer as its number on a quantitative scale', () => {
    const apply = applyColorScale({ type: 'linear', domain: [0, 10], scheme: 'blues' });
    expect([0n, 5n, 10n].map(apply)).toEqual([0, 5, 10].map(apply));
  });

  it('matches a 64-bit integer by identity on an ordinal scale', () => {
    const apply = applyColorScale({ type: 'ordinal', domain: [7n, 9n], range: ['#00f', '#f00'] });
    expect([apply(7n), apply(9n)]).toEqual(['#00f', '#f00']);
  });
});
