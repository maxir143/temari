function fold(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function collapse(value: string): string {
  return fold(value).replace(/\s+/g, ' ').trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function emailInInbound(email: string, bodies: readonly string[]): boolean {
  const needle = email.trim().toLowerCase();
  if (needle === '') return false;
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}._%+-])${escapeRegExp(needle)}(?![\\p{L}\\p{N}-]|\\.[\\p{L}\\p{N}])`,
    'u',
  );
  return bodies.some((body) => pattern.test(body.toLowerCase()));
}

function nameInInbound(name: string, bodies: readonly string[]): boolean {
  const needle = collapse(name);
  if (needle === '') return false;
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegExp(needle)}(?![\\p{L}\\p{N}])`,
    'u',
  );
  return bodies.some((body) => pattern.test(collapse(body)));
}

/**
 * Words of a home name or reply, folded: an ordinal mark (º, ª, with an optional dot and spaces)
 * is one space, other punctuation is one space too, except a dot or comma between two digits (an amount).
 */
function homeWords(value: string): string[] {
  return fold(value)
    .replace(/\s*\.?\s*[ºª]\s*/g, ' ')
    .replace(/(?<!\d)[.,]|[.,](?!\d)|[^\p{L}\p{N}.,]/gu, ' ')
    .split(' ')
    .filter((word) => word !== '');
}

/** True when the home name appears in the text as whole words, with the ordinal and punctuation rule on both sides. */
export function homeNameIn(name: string, text: string): boolean {
  const needle = homeWords(name);
  if (needle.length === 0) return false;
  const words = homeWords(text);
  return words.some((_, start) => needle.every((word, offset) => words[start + offset] === word));
}

/** True when every sent contact value appears in one of the lead's own inbound messages. */
export function contactInInbound(
  input: { name?: string; email?: string },
  bodies: readonly string[],
): boolean {
  const hasName = input.name !== undefined;
  const hasEmail = input.email !== undefined;
  if (!hasName && !hasEmail) return false;
  if (hasEmail && !emailInInbound(input.email ?? '', bodies)) return false;
  if (hasName && !nameInInbound(input.name ?? '', bodies)) return false;
  return true;
}

/**
 * The stored name or email one of the replaced texts held as whole words and the replacement
 * does not: the value an edit corrects. Anything the new text still holds is kept.
 */
export function contactCorrectionFor(
  stored: { name: string | null; emails: readonly string[] },
  replaced: readonly string[],
  replacement: string,
): { name?: string; email?: string } {
  const correction: { name?: string; email?: string } = {};
  if (stored.name && replaced.some((text) => nameInInbound(stored.name!, [text])) && !nameInInbound(stored.name, [replacement])) {
    correction.name = stored.name;
  }
  const email = stored.emails.find((value) =>
    replaced.some((text) => emailInInbound(value, [text])) && !emailInInbound(value, [replacement]));
  if (email !== undefined) correction.email = email;
  return correction;
}
