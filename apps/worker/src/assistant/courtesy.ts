/**
 * Phrases are normalized: lowercase, no accents, no punctuation or emoji. Longest match wins.
 * `thanks` counts as the thanks or goodbye word; `context` only counts next to one;
 * `accept` is an acceptance word, allowed next to one only when the last outbound has no question.
 */
type Kind = 'thanks' | 'context' | 'accept';
const PHRASES: ReadonlyArray<readonly [string, Kind]> = [
  ['thank you so much', 'thanks'],
  ['thank you very much', 'thanks'],
  ['thank you', 'thanks'],
  ['thanks', 'thanks'],
  ['have a nice day', 'thanks'],
  ['goodbye', 'thanks'],
  ['bye', 'thanks'],
  ['regards', 'thanks'],
  ['muchas gracias', 'thanks'],
  ['mil gracias', 'thanks'],
  ['muchisimas gracias', 'thanks'],
  ['gracias', 'thanks'],
  ['muy amable', 'thanks'],
  ['saludos', 'thanks'],
  ['hasta luego', 'thanks'],
  ['adios', 'thanks'],
  ['igualmente', 'thanks'],
  ['quedo pendiente', 'thanks'],
  ['quedo pendientes', 'thanks'],
  ['estamos pendiente', 'thanks'],
  ['estamos pendientes', 'thanks'],
  ['estaremos pendiente', 'thanks'],
  ['estaremos pendientes', 'thanks'],
  ['buen dia', 'context'],
  ['buenos dias', 'context'],
  ['buenas tardes', 'context'],
  ['buenas noches', 'context'],
  ['ok', 'accept'],
  ['vale', 'accept'],
  ['si', 'accept'],
  ['claro', 'accept'],
  ['perfecto', 'accept'],
  ['de acuerdo', 'accept'],
  ['listo', 'accept'],
  ['excelente', 'accept'],
  ['yes', 'accept'],
  ['sure', 'accept'],
  ['great', 'accept'],
  ['perfect', 'accept'],
];

const PHRASE_KIND = new Map<string, Kind>(PHRASES);
const MAX_WORDS = Math.max(...PHRASES.map(([phrase]) => phrase.split(' ').length));

function words(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter((word) => word !== '');
}

type Part = { thanks: boolean; context: boolean; accept: boolean };

/** Null when the message holds any word that is not a courtesy phrase. */
function partOf(text: string): Part | null {
  const tokens = words(text);
  if (tokens.length === 0) return null;
  const part: Part = { thanks: false, context: false, accept: false };
  let at = 0;
  while (at < tokens.length) {
    let matched = false;
    for (let size = Math.min(MAX_WORDS, tokens.length - at); size >= 1; size -= 1) {
      const kind = PHRASE_KIND.get(tokens.slice(at, at + size).join(' '));
      if (kind === undefined) continue;
      if (kind === 'thanks') part.thanks = true;
      if (kind === 'context') part.context = true;
      if (kind === 'accept') part.accept = true;
      at += size;
      matched = true;
      break;
    }
    if (!matched) return null;
  }
  return part;
}

/**
 * True when every inbound since the last outbound is only courtesy words and at least one
 * thanks or goodbye. A plain greeting, a name, a number, a link, "no" or any question is not courtesy.
 */
export function onlyCourtesy(newInbounds: string[], lastOutbound: string | null): boolean {
  if (newInbounds.length === 0 || lastOutbound === null) return false;
  const questionAsked = /[?¿]/.test(lastOutbound);
  let thanks = false;
  for (const body of newInbounds) {
    const part = partOf(body);
    if (part === null) return false;
    if ((part.context || part.accept) && !part.thanks) return false;
    if (part.accept && questionAsked) return false;
    if (part.thanks) thanks = true;
  }
  return thanks;
}
