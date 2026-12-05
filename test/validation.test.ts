import { describe, expect, it } from 'vitest';

import {
  MAX_CREATE_STUDENT_BODY_BYTES,
  MAX_FULL_NAME_LENGTH,
  MAX_GROUP_LENGTH,
  MAX_PAGE_LIMIT,
  parseCreateStudentInput,
  parsePaginationQuery,
} from '../src/students/validation';

describe('parseCreateStudentInput', () => {
  it('trims valid fields and keeps extra fields out of the result', () => {
    const result = parseCreateStudentInput(
      JSON.stringify({
        fullName: '  Іван Петренко  ',
        group: '  ІП-21  ',
        ignored: 'value',
      }),
    );

    expect(result).toEqual({
      ok: true,
      value: { fullName: 'Іван Петренко', group: 'ІП-21' },
    });
  });

  it('accepts values at the maximum length', () => {
    const result = parseCreateStudentInput(
      JSON.stringify({
        fullName: 'a'.repeat(MAX_FULL_NAME_LENGTH),
        group: 'b'.repeat(MAX_GROUP_LENGTH),
      }),
    );

    expect(result.ok).toBe(true);
  });

  it('keeps the maximum valid payload below the request size limit', () => {
    const body = JSON.stringify({
      fullName: 'ї'.repeat(MAX_FULL_NAME_LENGTH),
      group: 'ї'.repeat(MAX_GROUP_LENGTH),
    });

    expect(Buffer.byteLength(body, 'utf8')).toBeLessThan(
      MAX_CREATE_STUDENT_BODY_BYTES,
    );
  });

  it.each([
    ['ASCII', 'Sample Student'],
    ['Ukrainian with apostrophe and hyphen', 'Імʼя-Зразок'],
    ['Latin with diacritics', 'Élodie Núñez'],
    ['Cyrillic', 'Ирина Тестова'],
    ['Arabic', 'اسم تجريبي'],
    ['CJK', '山田 試験'],
    ['Devanagari with spacing marks', 'नमूना'],
    ['internal non-breaking space', 'Sample\u00A0Student'],
    ['decomposed combining sequence', 'Jose\u0301'],
    ['ZWNJ', 'نمونه\u200Cای'],
    ['ZWJ and emoji variation selector', '👩\u200D⚕\uFE0F'],
    ['combining grapheme joiner', 'a\u034F\u0301'],
    ['Khmer default-ignorable marks', 'ក\u17B4ខ\u17B5'],
    ['Mongolian variation selectors', 'ᠠ\u180Bᠠ\u180Cᠠ\u180Dᠠ\u180F'],
    ['variation selector boundaries', '字\uFE00字\uFE0F字\u{E0100}字\u{E01EF}'],
    ['supplementary-plane letter', '\u{10400}'],
    ['emoji', '😀'],
    ['visible punctuation only', "?!-'"],
    ['unassigned code point with visible content', 'A\u0378'],
    ['JavaScript trim boundaries', '\t\n\uFEFFA\u00A0\u2028\u2029\r'],
  ])('accepts %s in both fields and preserves the trimmed values', (_label, value) => {
    const trimmed = value.trim();
    const body = JSON.stringify({ fullName: value, group: value });

    expect(parseCreateStudentInput(body)).toEqual({
      ok: true,
      value: { fullName: trimmed, group: trimmed },
    });
  });

  describe.each([
    { field: 'fullName', maxLength: MAX_FULL_NAME_LENGTH },
    { field: 'group', maxLength: MAX_GROUP_LENGTH },
  ])('$field Unicode validation', ({ field, maxLength }) => {
    function expectFieldError(value: string, error: string) {
      const body = JSON.stringify({
        fullName: 'Sample Student',
        group: 'G1',
        [field]: value,
      });

      expect(parseCreateStudentInput(body)).toEqual({ ok: false, error });
    }

    it.each([
      ['empty', ''],
      ['whitespace only after trim', ' \t\n\r\u00A0\uFEFF\u2028\u2029'],
    ])('requires a value for %s', (_label, value) => {
      expectFieldError(value, `${field} must be a non-empty string`);
    });

    it.each([
      ['Zero Width Space (before the visible-content check)', '\u200B'],
      ['Word Joiner', 'A\u2060B'],
      ['internal BOM', 'A\uFEFFB'],
      ['NUL', 'A\u0000B'],
      ['internal control', 'A\u007FB'],
      ['internal TAB', 'A\tB'],
      ['internal LF', 'A\nB'],
      ['internal CR', 'A\rB'],
      ['bidi embedding', 'A\u202AB'],
      ['bidi override', 'A\u202EB'],
      ['bidi isolation', 'A\u2067B'],
      ['bidi direction marks', 'A\u061C\u200E\u200FB'],
      ['line separator', 'A\u2028B'],
      ['paragraph separator', 'A\u2029B'],
      ['Hangul choseong filler', 'A\u115FB'],
      ['Hangul jungseong filler', 'A\u1160B'],
      ['Hangul filler', 'A\u3164B'],
      ['halfwidth Hangul filler', 'A\uFFA0B'],
      ['Braille blank', '\u2800'],
      ['lone high surrogate', 'A\uD800B'],
      ['lone low surrogate', 'A\uDFFFB'],
      ['noncharacter range start', 'A\uFDD0B'],
      ['noncharacter range end', 'A\uFDEFB'],
      ['BMP plane-end noncharacter', 'A\uFFFFB'],
      ['supplementary plane-end noncharacter', 'A\u{1FFFE}B'],
      ['last Unicode noncharacter', 'A\u{10FFFF}B'],
      ['soft hyphen', 'A\u00ADB'],
      ['shorthand format control', 'A\u{1BCA0}B'],
      ['default-ignorable tag', 'A\u{E0061}B'],
      ['format character outside default-ignorables', 'A\u0600B'],
    ])('rejects unsupported characters: %s', (_label, value) => {
      expectFieldError(value, `${field} contains unsupported characters`);
    });

    it.each([
      ['ZWNJ only', '\u200C'],
      ['ZWJ only', '\u200D'],
      ['nonspacing marks only (Mn)', '\u0301\u0308'],
      ['enclosing mark only (Me)', '\u20DD'],
      ['spacing combining mark only (Mc)', '\u093E'],
      ['variation selectors only', '\uFE0F\u{E0100}'],
      ['allowed default-ignorables and spaces', '\u034F \u17B4\u180B'],
      ['unassigned code point only', '\u0378'],
    ])('requires visible content for %s', (_label, value) => {
      expectFieldError(value, `${field} must contain visible characters`);
    });

    it('checks length before character errors', () => {
      expectFieldError(
        '\u200B'.repeat(maxLength + 1),
        `${field} must be at most ${maxLength} characters`,
      );
    });
  });

  it('accepts escaped quotes and backslashes without rewriting them', () => {
    const value = { fullName: '"\\', group: 'G1' };
    const body = JSON.stringify(value);

    expect(Buffer.byteLength(body, 'utf8')).toBe(32);
    expect(parseCreateStudentInput(body)).toEqual({ ok: true, value });
  });

  it.each([
    ['missing body', undefined],
    ['empty body', ''],
    ['whitespace-only body', '   '],
    ['malformed JSON', '{"fullName":'],
    ['JSON array', '[]'],
    ['JSON null', 'null'],
    ['JSON string', '"student"'],
    ['missing fullName', JSON.stringify({ group: 'ІП-21' })],
    ['non-string fullName', JSON.stringify({ fullName: 42, group: 'ІП-21' })],
    ['whitespace fullName', JSON.stringify({ fullName: '   ', group: 'ІП-21' })],
    [
      'too long fullName',
      JSON.stringify({
        fullName: 'a'.repeat(MAX_FULL_NAME_LENGTH + 1),
        group: 'ІП-21',
      }),
    ],
    ['missing group', JSON.stringify({ fullName: 'Іван Петренко' })],
    [
      'non-string group',
      JSON.stringify({ fullName: 'Іван Петренко', group: 21 }),
    ],
    [
      'whitespace group',
      JSON.stringify({ fullName: 'Іван Петренко', group: '   ' }),
    ],
    [
      'too long group',
      JSON.stringify({
        fullName: 'Іван Петренко',
        group: 'b'.repeat(MAX_GROUP_LENGTH + 1),
      }),
    ],
  ])('rejects %s', (_caseName, body) => {
    const result = parseCreateStudentInput(body);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toEqual(expect.any(String));
      expect(result.error.length).toBeGreaterThan(0);
    }
  });
});

describe('parsePaginationQuery', () => {
  it('uses the default limit when query parameters are missing', () => {
    expect(parsePaginationQuery(undefined)).toEqual({
      ok: true,
      value: { limit: 20 },
    });
    expect(parsePaginationQuery(null)).toEqual({
      ok: true,
      value: { limit: 20 },
    });
    expect(parsePaginationQuery({})).toEqual({
      ok: true,
      value: { limit: 20 },
    });
  });

  it('accepts the minimum and maximum limits', () => {
    expect(parsePaginationQuery({ limit: '1' })).toEqual({
      ok: true,
      value: { limit: 1 },
    });
    expect(parsePaginationQuery({ limit: String(MAX_PAGE_LIMIT) })).toEqual({
      ok: true,
      value: { limit: MAX_PAGE_LIMIT },
    });
  });

  it('keeps a provided cursor for the handler to decode', () => {
    expect(parsePaginationQuery({ limit: '50', cursor: 'opaque-cursor' })).toEqual(
      {
        ok: true,
        value: { limit: 50, cursor: 'opaque-cursor' },
      },
    );
  });

  it.each(['0', '101', 'abc', '1.5', '-1', ''])(
    'rejects invalid limit %j',
    (limit) => {
      const result = parsePaginationQuery({ limit });

      expect(result.ok).toBe(false);
    },
  );

  it('rejects an empty cursor', () => {
    const result = parsePaginationQuery({ cursor: '' });

    expect(result.ok).toBe(false);
  });
});
