import type { MediaLink } from '@temari/contracts';
import { leadWords as wordsOfLead } from './lead-media.ts';
export type AskedTopic = 'lugar' | 'presupuesto' | 'operacion' | 'plazo';

export type AskedMessage = { direction: string; body: string; attachments?: readonly MediaLink[] };

const TOPICS: readonly AskedTopic[] = ['lugar', 'presupuesto', 'operacion', 'plazo'];
const PLACE = /\b(ciudad|zona|colonia|barrio|alcaldia|ubicacion|city|area|neighborhood|neighbourhood|location)/;
const PRICE = /\b(presupuesto|rango de precio|budget|price range)/;
const BUY = /\b(comprar|compra|venta|buy|purchase)/;
const RENT = /\b(rentar|renta|alquilar|alquiler|rent|lease)/;
const TERM = /\b(plazo|para cuando|mudar|timeline|how soon|when\b.*\b(move|buy))/;
const CLOCK = /\b\d{1,2}:\d{2}\b/;

/** Topics the assistant asked about in at least 2 of its newest 3 outbound messages, each answered by the lead. */
export function topicsAskedTwice(messages: readonly AskedMessage[]): AskedTopic[] {
  const outbound = messages.flatMap((message, index) => (message.direction === 'outbound' ? [index] : []));
  const counts = new Map<AskedTopic, number>();
  for (const index of outbound.slice(-3)) {
    if (!answeredBeforeNextOutbound(messages, index)) continue;
    for (const topic of topicsInQuestions(messages[index]!.body)) {
      counts.set(topic, (counts.get(topic) ?? 0) + 1);
    }
  }
  return TOPICS.filter((topic) => (counts.get(topic) ?? 0) >= 2);
}

/** An unanswered repeat does not count: the lead must reply before the next outbound. */
function answeredBeforeNextOutbound(messages: readonly AskedMessage[], index: number): boolean {
  for (let next = index + 1; next < messages.length; next++) {
    if (messages[next]!.direction === 'inbound') return true;
    if (messages[next]!.direction === 'outbound') return false;
  }
  return false;
}

const ENDING_QUESTION = /(¿[^¿?]*\?)([\s\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]*)$/u;
/**
 * A question is `¿…?`, or text ending in `?` that starts after the last `.`, `!`, `?`, `;`, `:` or line break.
 * A `.` or `:` between digits (a price, a clock time) and an abbreviation's dot (a.m.) are not boundaries.
 */
const QUESTION = /¿[^?]*\?|(?:[^.!?;:\n¿]|(?<=\d)[.:](?=\d)|\.(?=\p{L})|(?<=\p{L}\.\p{L})\.)*\?/gu;
/** The reply's final question without `¿`: a comma also starts a new sentence part, so it is a boundary here. */
const BARE_ENDING = /((?:[^.!?;:\n¿,]|(?<=\d)[.,:](?=\d)|\.(?=\p{L})|(?<=\p{L}\.\p{L})\.)*)\?([\s\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]*)$/u;
const DAY_OR_VISIT = /\b(lunes|martes|miercoles|jueves|viernes|sabado|domingo|hoy|manana|visita|cita|hora|monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|visits?|viewings?|tours?|appointments?|hours?|time slots?)\b/;

/**
 * Removes the reply's last question when it ends the reply, names an open topic and repeats one of the
 * 2 newest outbound questions the lead has already answered. Leaves the reply unchanged otherwise.
 */
export function dropRepeatedQuestion(reply: string, messages: readonly AskedMessage[]): string {
  const ending = questionAtEnd(reply);
  if (ending === null) return reply;
  const { question, index, trailing } = ending;
  const topics = topicsInQuestions(question);
  // A place question is the only way forward after a dead end, so it stays.
  if (topics.size === 0 || topics.has('lugar') || DAY_OR_VISIT.test(folded(question))) return reply;
  if (!repeatsAnsweredQuestion(question, topics, messages)) return reply;
  const before = reply.slice(0, index).trimEnd();
  // After a comma the question is part of the sentence, so removing it would break the sentence.
  // After an opening ¿ the question's start is unclear, so it stays.
  if (before.endsWith(',') || before.endsWith('¿')) return reply;
  let left = before.replace(/[;:]$/, '.');
  if (trailing.trim() !== '') left = `${left} ${trailing.trim()}`;
  return wordCount(left) >= 4 ? left : reply;
}

/** The reply's final question: the `¿…?` form, or one written without `¿` that starts after the last boundary. */
function questionAtEnd(reply: string): { question: string; index: number; trailing: string } | null {
  const ending = ENDING_QUESTION.exec(reply);
  if (ending) return { question: ending[1]!, index: ending.index, trailing: ending[2]! };
  const bare = BARE_ENDING.exec(reply);
  if (bare) return { question: `${bare[1]!}?`, index: bare.index, trailing: bare[2]! };
  return null;
}

function repeatsAnsweredQuestion(
  question: string,
  topics: Set<AskedTopic>,
  messages: readonly AskedMessage[],
): boolean {
  const outbound = messages.flatMap((message, index) => (message.direction === 'outbound' ? [index] : []));
  for (const index of outbound.slice(-2)) {
    if (!messages.slice(index + 1).some((message) => message.direction === 'inbound')) continue;
    for (const asked of questionsIn(messages[index]!.body)) {
      const askedTopics = topicsInQuestions(asked);
      if (![...askedTopics].some((topic) => topics.has(topic))) continue;
      if (similarWords(asked, question) >= 0.7) return true;
    }
  }
  return false;
}

/** Shared words over all distinct words of both questions (3+ letters, accents folded). */
function similarWords(a: string, b: string): number {
  const wordsA = wordSet(a);
  const wordsB = wordSet(b);
  let shared = 0;
  for (const word of wordsA) if (wordsB.has(word)) shared++;
  const all = new Set([...wordsA, ...wordsB]).size;
  return all === 0 ? 0 : shared / all;
}

function wordSet(text: string): Set<string> {
  return new Set(folded(text).match(/\p{L}{3,}/gu) ?? []);
}

function wordCount(text: string): number {
  return folded(text).match(/\p{L}{3,}/gu)?.length ?? 0;
}

function folded(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[\u2018\u2019\u00b4`]/g, "'");
}

function questionsIn(body: string): string[] {
  return [...body.matchAll(QUESTION)].map((match) => match[0]);
}

function topicsInQuestions(body: string): Set<AskedTopic> {
  const text = body.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  const found = new Set<AskedTopic>();
  for (const question of questionsIn(text)) {
    if (question.includes('horario') || CLOCK.test(question)) continue;
    if (PLACE.test(question)) found.add('lugar');
    if (PRICE.test(question)) found.add('presupuesto');
    if (BUY.test(question) && RENT.test(question)) found.add('operacion');
    if (TERM.test(question)) found.add('plazo');
  }
  return found;
}

const NOT_FOUND = /\b(no encontre|no encuentro|no aparece|no aparecen|no localice|i didn't find|i couldn't find|i don't see|i can't find)\b/;
const NOT_FOUND_PHRASE = new RegExp(NOT_FOUND.source, 'g');
const CONTRAST = /\b(pero|but|si|encontre|encontramos|found|tengo|tenemos|hay|ofrezco|offer|instead|en cambio)\b/;
const LEANS_ON_IT = /^(tampoco|pero|asi que|por eso|neither|but|so|however)\b/;
const MONEY = /\$|€|\b(pesos?|mdp|mxn|usd|dolares|euros?|mil|millon|millones|million|millions)\b/;
const LIST_ITEM = /^([-*•·]|\d+[.)])(\s|$)/u;
const LEANS_ON_CUT_SI = /^sí (aparece|aparecen|encontr|hay|tengo|tenemos)/;
const LEANS_ON_CUT_EN = /^(i did find|i do see|there is|there are)\b/;
/** Not-found verbs, articles, prepositions and naming words: they never make two sentences the same thing. */
const FUNCTION_WORDS = new Set([
  'encontre', 'encuentro', 'aparece', 'aparecen', 'localice', 'didn', 'couldn', 'don', 'can', 'find', 'see',
  'con', 'del', 'las', 'los', 'por', 'que', 'para', 'una', 'uno', 'unos', 'unas', 'como', 'esa', 'ese', 'esta', 'este',
  'the', 'and', 'for', 'with', 'that', 'this', 'any', 'under', 'what', 'about', 'how', 'you', 'your', 'there', 'here',
  'called', 'named', 'nombre', 'name', 'exact', 'exacto', 'exacta', 'ahora', 'actual',
]);
/** Home types and listing words: they count for the lead's newest message, not for the similarity of two sentences. */
const LISTING_WORDS = new Set([
  'ficha', 'fichas', 'desarrollo', 'desarrollos', 'vivienda', 'viviendas', 'piso', 'pisos', 'proyecto', 'proyectos',
  'zona', 'zonas', 'area', 'areas', 'development', 'project', 'casa', 'casas', 'departamento', 'departamentos',
  'depto', 'deptos', 'propiedad', 'propiedades', 'inmueble', 'inmuebles', 'opcion', 'opciones', 'listado', 'listados',
  'registrado', 'registrada', 'registrados', 'registradas', 'ubicacion', 'venta', 'renta', 'disponible', 'disponibles',
  'home', 'homes', 'house', 'houses', 'apartment', 'apartments', 'condo', 'condos', 'property', 'properties',
  'listing', 'listings', 'option', 'options', 'registered', 'location', 'sale', 'rent', 'available',
]);
/** Words that mean the same for the lead's newest message: a plural is its singular, and the rent and sale verbs. */
const SAME_WORD: Record<string, string> = {
  rentar: 'renta', rent: 'renta', rental: 'renta', vender: 'venta', sell: 'venta', sale: 'venta',
};

/**
 * Removes the reply's sentence that only says something was not found when one of the 3 newest outbound
 * messages, answered by the lead, said the same about the same thing and the lead's newest message does not
 * name it again. Leaves the reply unchanged otherwise. Removes at most one sentence.
 */
export function dropRepeatedNotFound(reply: string, messages: readonly AskedMessage[]): string {
  const outbound = messages.flatMap((message, index) => (message.direction === 'outbound' ? [index] : []));
  const newestOutbound = outbound.at(-1) ?? -1;
  // A listing word the lead names still counts: "¿y en renta?" keeps a sentence about renta.
  const leadWords = namingWords(
    messages.slice(newestOutbound + 1).filter((message) => message.direction === 'inbound').map((message) => wordsOfLead(message)).join(' '),
  );
  const earlier = outbound.slice(-3)
    .filter((index) => answeredBeforeNextOutbound(messages, index))
    .flatMap((index) => notFoundTopics(messages[index]!.body));
  const spans = sentenceSpans(reply);
  for (let k = 0; k < spans.length; k++) {
    const { start, end } = spans[k]!;
    const sentence = reply.slice(start, end).trim();
    if (!isNotFound(sentence) || LIST_ITEM.test(lineFrom(reply, start, end))) continue;
    const words = topicWords(sentence);
    if (words.size === 0 || !earlier.some((past) => overlap(words, past) >= 0.6)) continue;
    if ([...namingWords(sentence)].some((word) => leadWords.has(word))) continue;
    if (CONTRAST.test(folded(sentence).replace(NOT_FOUND_PHRASE, ' ')) || MONEY.test(folded(sentence))) continue;
    const next = spans[k + 1];
    if (next && leansOnCut(reply.slice(next.start, next.end).trim(), sentence)) continue;
    const result = joinWithout(reply, start, end);
    if (wordCount(result) >= 4) return result;
  }
  return reply;
}

/** The next sentence depends on the cut one: a contrast, or an English contrast joined by `;`. */
function leansOnCut(next: string, cut: string): boolean {
  const plain = folded(next).replace(/^[^\p{L}]+/u, '');
  if (LEANS_ON_IT.test(plain)) return true;
  if (LEANS_ON_CUT_SI.test(next.normalize('NFC').toLowerCase().replace(/^[^\p{L}]+/u, ''))) return true;
  return cut.endsWith(';') && LEANS_ON_CUT_EN.test(plain);
}

function isNotFound(sentence: string): boolean {
  return !/[?¿]/.test(sentence) && NOT_FOUND.test(folded(sentence));
}

function notFoundTopics(body: string): Set<string>[] {
  return sentenceSpans(body)
    .map(({ start, end }) => body.slice(start, end).trim())
    .filter(isNotFound)
    .map(topicWords);
}

/** Words that name the thing: 3+ letters, not a function word or a listing word. */
function topicWords(text: string): Set<string> {
  return new Set((folded(text).match(/\p{L}+/gu) ?? []).filter((word) => word.length >= 3
    && !FUNCTION_WORDS.has(word) && !LISTING_WORDS.has(word)));
}

/** Every word that is not a function word, as one form: plural and rent or sale verbs share a form. */
function namingWords(text: string): Set<string> {
  return new Set((folded(text).match(/\p{L}+/gu) ?? []).filter((word) => word.length >= 3 && !FUNCTION_WORDS.has(word))
    .map((word) => {
      const singular = word.length >= 4 && word.endsWith('s') ? word.slice(0, -1) : word;
      return SAME_WORD[singular] ?? singular;
    }));
}

/** Shared words over all distinct words of both sets. */
function overlap(a: Set<string>, b: Set<string>): number {
  const all = new Set([...a, ...b]).size;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  return all === 0 ? 0 : shared / all;
}

/** Sentence spans of a text: `.`, `!`, `?`, `;`, `:`, line breaks and `¿` split, with the same dot rules as QUESTION. */
export function sentenceSpans(text: string): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  let start = 0;
  const cut = (end: number, next: number) => {
    if (text.slice(start, end).trim() !== '') spans.push({ start, end });
    start = next;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (char === '¿') {
      cut(i, i);
    } else if (char === '\n') {
      cut(i, i + 1);
    } else if ('.!?;:'.includes(char) && !isInnerDot(text, i)) {
      let end = i + 1;
      while (end < text.length && '.!?;'.includes(text[end]!)) end++;
      cut(end, end);
    }
  }
  cut(text.length, text.length);
  return spans;
}

/** A `.` or `:` inside a number (3.5, 3.º, 10:00), inside a word or in an abbreviation (a.m., a. m.) is not a boundary. */
function isInnerDot(text: string, i: number): boolean {
  const before = text.slice(0, i);
  const after = text.slice(i + 1);
  if (text[i] === ':') return /\d$/u.test(before) && /^\d/u.test(after);
  return (/\d$/u.test(before) && /^\d/u.test(after))
    || /^\p{L}/u.test(after)
    || /\p{L}\.\p{L}$/u.test(before)
    || (/(?:^|[^\p{L}])[ap]$/iu.test(before) && /^ ?m\./iu.test(after));
}

function lineFrom(reply: string, start: number, end: number): string {
  const lineStart = reply.slice(0, start).lastIndexOf('\n') + 1;
  return reply.slice(lineStart, end).trimStart();
}

/** Removes the sentence between start and end; the sentence after it starts with a capital letter. */
function joinWithout(reply: string, start: number, end: number): string {
  const left = reply.slice(0, start).trimEnd().replace(/[;:]$/, '.');
  const right = reply.slice(end).trimStart();
  const opening = right.match(/^[¿¡]?/u)![0];
  const rest = right.slice(opening.length);
  const capitalized = opening + rest.charAt(0).toUpperCase() + rest.slice(1);
  if (left === '') return capitalized;
  if (right === '') return left;
  const gap = reply.slice(reply.slice(0, start).trimEnd().length, start) + reply.slice(end, reply.length - right.length);
  return `${left}${gap.includes('\n') ? '\n' : ' '}${capitalized}`;
}
