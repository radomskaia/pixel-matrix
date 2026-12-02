import { describe, expect, it } from 'vitest';

import { isRecord, toError } from '../src/narrow.ts';

describe('toError', () => {
  it('keeps an Error, and makes one of anything else thrown', () => {
    const error = new Error('boom');

    expect(toError(error)).toBe(error);
    expect(toError('boom')).toEqual(new Error('boom'));
    expect(toError(null).message).toBe('null');
  });
});

describe('isRecord', () => {
  it('takes a plain object, not null or an array', () => {
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord('text')).toBe(false);
  });
});
