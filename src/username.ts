export const USERNAME_MIN = 6;
export const USERNAME_MAX = 32;
export const USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{5,31}$/;
export const USERNAME_RULES = `Use ${USERNAME_MIN}–${USERNAME_MAX} letters, numbers, underscores or hyphens, starting with a letter or number.`;

export function isValidUsername(value: unknown): value is string {
  return typeof value === 'string' && USERNAME_PATTERN.test(value);
}
