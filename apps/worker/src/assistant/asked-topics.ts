export type AskedTopic = 'lugar' | 'presupuesto' | 'operacion' | 'plazo';

export type AskedMessage = { direction: string; body: string };

const TOPICS: readonly AskedTopic[] = ['lugar', 'presupuesto', 'operacion', 'plazo'];
const PLACE = /\b(ciudad|zona|colonia|barrio|alcaldia|ubicacion)/;
const PRICE = /\b(presupuesto|rango de precio)/;
const BUY = /\b(comprar|compra|venta)/;
const RENT = /\b(rentar|renta|alquilar|alquiler)/;
const TERM = /\b(plazo|para cuando|mudar)/;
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

function topicsInQuestions(body: string): Set<AskedTopic> {
  const text = body.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  const found = new Set<AskedTopic>();
  for (const [, question] of text.matchAll(/¿([^?]*)\?/g)) {
    if (question === undefined || question.includes('horario') || CLOCK.test(question)) continue;
    if (PLACE.test(question)) found.add('lugar');
    if (PRICE.test(question)) found.add('presupuesto');
    if (BUY.test(question) && RENT.test(question)) found.add('operacion');
    if (TERM.test(question)) found.add('plazo');
  }
  return found;
}
