export type AskedTopic = 'lugar' | 'presupuesto' | 'operacion' | 'plazo';

export type AskedMessage = { direction: string; body: string };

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
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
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
