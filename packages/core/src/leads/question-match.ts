/**
 * Words that only say "we do not have it" or point at the source (es + en, constant).
 * Nothing about homes or money belongs here.
 */
const FILLER = new Set([
  // es: having it, source and existence verbs
  'tengo', 'tenemos', 'consta', 'constan', 'figura', 'figuran', 'aparece', 'aparecen',
  'indica', 'indican', 'especifica', 'especifican', 'incluye', 'incluyen',
  'confirma', 'confirman', 'confirmar', 'confirmado', 'confirmados', 'confirmada', 'confirmadas',
  'confirmo', 'confirmamos',
  'registrado', 'registrados', 'registrada', 'registradas',
  'encontre', 'encuentro', 'puedo', 'puede', 'informacion', 'dato', 'datos', 'detalle', 'detalles',
  'ficha', 'fichas', 'inventario', 'disponible', 'disponibles', 'sobre', 'para', 'esta', 'estan',
  'tampoco', 'agente',
  // en
  'have', 'find', 'found', 'show', 'shows', 'list', 'listed', 'listing', 'listings',
  'include', 'includes', 'specify', 'specified', 'specifies', 'confirm', 'confirmed',
  'information', 'detail', 'details', 'data', 'record', 'records', 'available', 'about',
  'agent', 'whether', 'doesn', 'isn', 'aren', 'don', 'couldn',
]);

const MIN_WORD_LENGTH = 4;
const CONTAINMENT = 0.8;

/** Lowercase, accents and punctuation removed, whitespace collapsed. */
function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function contentWords(folded: string): Set<string> {
  const found = folded.match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(found.filter((word) => word.length >= MIN_WORD_LENGTH && !FILLER.has(word)));
}

/**
 * True when `next` adds nothing to `earlier`: at least 0.8 of its content words appear in
 * `earlier`. Order matters; a next question with a new fact stays new. With no content
 * word left in `next`, it is the same only when the folded texts are equal.
 */
export function sameQuestion(earlier: string, next: string): boolean {
  const nextWords = contentWords(fold(next));
  if (nextWords.size === 0) return fold(earlier) === fold(next);
  const earlierWords = contentWords(fold(earlier));
  let contained = 0;
  for (const word of nextWords) if (earlierWords.has(word)) contained++;
  return contained / nextWords.size >= CONTAINMENT;
}
