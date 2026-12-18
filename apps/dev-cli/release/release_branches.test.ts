import { describe, expect, it } from 'vitest';
import { compareVersions, supportedReleaseBranches } from './release_branches.mts';

describe('supportedReleaseBranches', () => {
  it('picks the branches of the two latest minor releases by number, latest first', () => {
    expect({
      supported: supportedReleaseBranches([
        'release/0.9',
        'release/0.10',
        'release/0.2',
        'main',
        '',
      ]),
      one: supportedReleaseBranches(['release/0.2', 'main']),
      none: supportedReleaseBranches(['main', 'claude/release-scripts']),
    }).toEqual({
      supported: ['release/0.10', 'release/0.9'],
      one: ['release/0.2'],
      none: [],
    });
  });
});

describe('compareVersions', () => {
  it('compares versions by their numeric parts', () => {
    expect(
      [
        ['0.2.1', '0.2.0'],
        ['0.2.0', '0.2.0'],
        ['0.9.3', '0.10.0'],
      ].map(([a, b]) => Math.sign(compareVersions(a!, b!))),
    ).toEqual([1, 0, -1]);
  });
});
