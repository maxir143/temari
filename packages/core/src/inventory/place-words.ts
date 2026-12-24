/**
 * Pure word rules for place search. Inputs are already folded by `foldSql`
 * (trim, lowercase, accents folded, spaces collapsed); this module never folds
 * case or accents itself.
 */

export const CDMX_WORDS = ['ciudad', 'de', 'mexico'] as const;

const PHRASES: ReadonlyArray<{ from: readonly string[]; to: readonly string[] }> = [
  { from: ['d', 'f'], to: [...CDMX_WORDS] },
  { from: ['distrito', 'federal'], to: [...CDMX_WORDS] },
  { from: ['mexico', 'city'], to: [...CDMX_WORDS] },
  { from: ['cdmx'], to: [...CDMX_WORDS] },
  { from: ['df'], to: [...CDMX_WORDS] },
];

const SECTION_WORDS: ReadonlyMap<string, string> = new Map([
  ['i', '1'], ['ii', '2'], ['iii', '3'], ['iv', '4'],
  ['v', '5'], ['vi', '6'], ['vii', '7'], ['viii', '8'],
  ['ix', '9'], ['x', '10'], ['xi', '11'], ['xii', '12'],
  ['primera', '1'], ['primer', '1'], ['segunda', '2'], ['tercera', '3'],
  ['cuarta', '4'], ['quinta', '5'], ['sexta', '6'], ['septima', '7'],
  ['octava', '8'], ['novena', '9'], ['decima', '10'],
  ['1a', '1'], ['1ra', '1'], ['2a', '2'], ['2da', '2'],
  ['3a', '3'], ['3ra', '3'], ['4a', '4'], ['4ta', '4'],
  ['5a', '5'], ['5ta', '5'], ['6a', '6'], ['6ta', '6'],
  ['7a', '7'], ['7ma', '7'], ['8a', '8'], ['8va', '8'],
  ['9a', '9'], ['9na', '9'], ['10a', '10'], ['10ma', '10'],
]);

const ARTICLES = new Set(['el', 'la', 'los', 'las', 'the']);

const GENERIC_WORDS = new Set([
  'todo', 'toda', 'todos', 'todas', 'all',
  'colonia', 'col', 'barrio', 'distrito', 'alcaldia', 'delegacion', 'municipio',
  'seccion', 'secc', 'sec', 'section', 'neighborhood', 'neighbourhood',
]);

/** Split a folded text into the words place search compares. */
export function placeWords(folded: string): string[] {
  const tokens = folded.split(/[^\p{L}\p{N}]+/u).filter((token) => token.length > 0);

  const expanded: string[] = [];
  for (let index = 0; index < tokens.length;) {
    const phrase = PHRASES.find((item) => item.from.every(
      (word, offset) => tokens[index + offset] === word,
    ) && index + item.from.length <= tokens.length);
    if (phrase) {
      expanded.push(...phrase.to);
      index += phrase.from.length;
    } else {
      expanded.push(tokens[index]!);
      index += 1;
    }
  }

  const numeric = expanded.map((token) => SECTION_WORDS.get(token) ?? token);

  const kept: string[] = [];
  let dropFollowingDe = false;
  for (let index = 0; index < numeric.length; index += 1) {
    const token = numeric[index]!;
    if (ARTICLES.has(token)) continue;
    if (token === 'zona' && numeric[index + 1] === 'de') {
      index += 1;
      dropFollowingDe = false;
      continue;
    }
    if (GENERIC_WORDS.has(token)) {
      dropFollowingDe = true;
      continue;
    }
    if (dropFollowingDe && (token === 'de' || token === 'of')) {
      dropFollowingDe = false;
      continue;
    }
    dropFollowingDe = false;
    kept.push(token);
  }
  return kept.length > 0 ? kept : numeric;
}

export function isDigitWord(word: string): boolean {
  return /^\d+$/.test(word);
}

export function hasDigitWord(words: readonly string[]): boolean {
  return words.some(isDigitWord);
}

export function sameWords(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((word, index) => word === right[index]);
}

export function startsWithWords(sequence: readonly string[], prefix: readonly string[]): boolean {
  if (prefix.length === 0 || sequence.length < prefix.length) return false;
  return prefix.every((word, index) => sequence[index] === word);
}

export function containsAllWords(haystack: readonly string[], needle: readonly string[]): boolean {
  const counts = new Map<string, number>();
  for (const word of haystack) counts.set(word, (counts.get(word) ?? 0) + 1);
  for (const word of needle) {
    const left = counts.get(word) ?? 0;
    if (left === 0) return false;
    counts.set(word, left - 1);
  }
  return true;
}

export function sameSectionNumbers(a: readonly string[], b: readonly string[]): boolean {
  const left = a.filter(isDigitWord).sort();
  const right = b.filter(isDigitWord).sort();
  return left.length === right.length && left.every((word, index) => word === right[index]);
}

export function isCdmxWords(words: readonly string[]): boolean {
  return sameWords(words, CDMX_WORDS);
}

/** Remove matching parent word sequences from the end, repeating while possible. */
export function stripWordSuffix(
  words: readonly string[], segments: readonly (readonly string[])[],
): string[] {
  let rest = [...words];
  let changed = true;
  while (changed) {
    changed = false;
    for (const segment of segments) {
      if (segment.length === 0 || rest.length < segment.length) continue;
      const offset = rest.length - segment.length;
      if (segment.every((word, index) => rest[offset + index] === word)) {
        rest = rest.slice(0, offset);
        changed = true;
        break;
      }
    }
  }
  return rest;
}

/** Remove matching parent word sequences from the start, repeating while possible. */
export function stripWordPrefix(
  words: readonly string[], segments: readonly (readonly string[])[],
): string[] {
  let rest = [...words];
  let changed = true;
  while (changed) {
    changed = false;
    for (const segment of segments) {
      if (segment.length === 0 || rest.length < segment.length) continue;
      if (segment.every((word, index) => rest[index] === word)) {
        rest = rest.slice(segment.length);
        changed = true;
        break;
      }
    }
  }
  return rest;
}
