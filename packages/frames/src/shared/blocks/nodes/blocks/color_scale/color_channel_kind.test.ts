import { describe, expect, it } from 'vitest';
import {
  bool,
  decimal,
  dictionary,
  float64,
  int32,
  timestamp,
  uint64,
  utf8,
} from '@uwdata/flechette';
import { colorChannelKindOfType } from './color_channel_kind.ts';

describe('colorChannelKindOfType', () => {
  it('ramps over numbers and assigns every other type individually', () => {
    const types = {
      int32: int32(),
      uint64: uint64(),
      float64: float64(),
      decimal: decimal(18, 2),
      dictionaryOfFloats: dictionary(float64(), int32()),
      utf8: utf8(),
      dictionaryOfStrings: dictionary(utf8(), int32()),
      bool: bool(),
      timestamp: timestamp(),
    };
    expect(
      Object.fromEntries(
        Object.entries(types).map(([name, type]) => [name, colorChannelKindOfType(type)]),
      ),
    ).toEqual({
      int32: 'numeric',
      uint64: 'numeric',
      float64: 'numeric',
      decimal: 'numeric',
      dictionaryOfFloats: 'numeric',
      utf8: 'categorical',
      dictionaryOfStrings: 'categorical',
      bool: 'categorical',
      timestamp: 'categorical',
    });
  });
});
