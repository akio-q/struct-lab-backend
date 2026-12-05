import type { CreateStudentInput } from './types';

export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;
export const MAX_FULL_NAME_LENGTH = 200;
export const MAX_GROUP_LENGTH = 50;
export const MAX_CREATE_STUDENT_BODY_BYTES = 4096;

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export interface PaginationQuery {
  limit: number;
  cursor?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// Keep these character checks equivalent to the frontend registration validator.
const UNSUPPORTED_CHARACTER =
  /[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}\p{Noncharacter_Code_Point}\u2800]/u;
const UNSUPPORTED_FORMAT_CHARACTER = /(?![\u200C\u200D])\p{Cf}/u;
const DEFAULT_IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;
const ALLOWED_DEFAULT_IGNORABLE =
  /[\u034F\u17B4-\u17B5\u180B-\u180D\u180F\u200C-\u200D\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u;
const MEANINGFUL_CHARACTER =
  /[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cs}\p{Cf}\p{Cn}\p{M}\p{Zl}\p{Zp}]/u;

function hasUnsupportedCharacters(value: string): boolean {
  if (UNSUPPORTED_CHARACTER.test(value) || UNSUPPORTED_FORMAT_CHARACTER.test(value)) {
    return true;
  }

  for (const character of value) {
    if (DEFAULT_IGNORABLE.test(character) && !ALLOWED_DEFAULT_IGNORABLE.test(character)) {
      return true;
    }
  }
  return false;
}

/**
 * Parses and validates the POST /students request body.
 * Whitespace around values is trimmed before length checks.
 */
export const parseCreateStudentInput = (
  rawBody: string | undefined,
): ValidationResult<CreateStudentInput> => {
  if (rawBody === undefined || rawBody.trim() === '') {
    return { ok: false, error: 'Request body is required' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return { ok: false, error: 'Request body must be valid JSON' };
  }

  if (!isRecord(parsed)) {
    return { ok: false, error: 'Request body must be a JSON object' };
  }

  const fullName = typeof parsed.fullName === 'string' ? parsed.fullName.trim() : '';
  if (fullName.length === 0) {
    return { ok: false, error: 'fullName must be a non-empty string' };
  }
  if (fullName.length > MAX_FULL_NAME_LENGTH) {
    return {
      ok: false,
      error: `fullName must be at most ${MAX_FULL_NAME_LENGTH} characters`,
    };
  }
  if (hasUnsupportedCharacters(fullName)) {
    return { ok: false, error: 'fullName contains unsupported characters' };
  }
  if (!MEANINGFUL_CHARACTER.test(fullName)) {
    return { ok: false, error: 'fullName must contain visible characters' };
  }

  const group = typeof parsed.group === 'string' ? parsed.group.trim() : '';
  if (group.length === 0) {
    return { ok: false, error: 'group must be a non-empty string' };
  }
  if (group.length > MAX_GROUP_LENGTH) {
    return {
      ok: false,
      error: `group must be at most ${MAX_GROUP_LENGTH} characters`,
    };
  }
  if (hasUnsupportedCharacters(group)) {
    return { ok: false, error: 'group contains unsupported characters' };
  }
  if (!MEANINGFUL_CHARACTER.test(group)) {
    return { ok: false, error: 'group must contain visible characters' };
  }

  return { ok: true, value: { fullName, group } };
};

/**
 * Parses limit and cursor query parameters for GET /admin/students.
 * The cursor format itself is validated separately in cursor.ts.
 */
export const parsePaginationQuery = (
  query: Record<string, string | undefined> | null | undefined,
): ValidationResult<PaginationQuery> => {
  const rawLimit = query?.limit;
  let limit = DEFAULT_PAGE_LIMIT;

  if (rawLimit !== undefined) {
    if (!/^\d+$/.test(rawLimit)) {
      return {
        ok: false,
        error: `limit must be an integer between 1 and ${MAX_PAGE_LIMIT}`,
      };
    }

    limit = Number(rawLimit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
      return {
        ok: false,
        error: `limit must be an integer between 1 and ${MAX_PAGE_LIMIT}`,
      };
    }
  }

  const cursor = query?.cursor;
  if (cursor !== undefined && cursor.length === 0) {
    return { ok: false, error: 'cursor must not be empty' };
  }

  return {
    ok: true,
    value: cursor === undefined ? { limit } : { limit, cursor },
  };
};
