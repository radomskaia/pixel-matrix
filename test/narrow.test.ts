import { describe, expect, it } from 'vitest';

import { hasVersion, isRecord, toError } from '../src/shared/narrow.ts';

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

describe('hasVersion', () => {
  it("takes a package.json's fields with a version", () => {
    expect(hasVersion({ name: 'x', version: '1.2.3' })).toBe(true);
    expect(hasVersion({ version: 1 })).toBe(false);
    expect(hasVersion(null)).toBe(false);
  });
});
