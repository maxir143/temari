import { sentenceSpans } from './asked-topics.ts';

/**
 * Names the fact a reply leaves for a person to confirm ("un agente podrá confirmarla"): the reply's sentence
 * without the person's clause, else the previous sentence when it has a negation, else the person's sentence when
 * a fact follows its verb, else the lead's text.
 */

/** A person with an indefinite or possessive form; a relative clause right after the person is not a person statement. */
const PERSON = /\b(?:(?:un|una|alg[uú]n|alg[uú]na|nuestr[oa]s?|mi|tu|su)\s+(?:agentes?|asesor(?:a|es|as)?|personas?|equipo|compa[ñn]er[oa]s?)|(?:an?|one of our|our|another)\s+(?:agents?|advisors?|colleagues?|team members?|teams?)|someone)\b/giu;
const RELATIVE = /^\s+(?:que|who|that)\b/i;
const VERB = new RegExp(String.raw`\b(?:confirm|aclar|verific|revis|explic|inform|orient|ampli|facilit|comprob|comprueb)(?:ar|ando|an|a|ara|aran|are|aremos)(?!cion)\w*|\b(?:confirm|clarify|check|verify|explain)(?:s|ed|ing)?\b|\b(?:find out|get back|let you know)\b`);
/** A question or offer asks a person to act: today's verbs, or an asking verb. */
const ASK = new RegExp(String.raw`(?:${VERB.source})|\b(?:pedir|pida|solicitar|solicite|consultar|consulte|preguntar|pregunte|avisar|avise|compartir|comparta|enviar|envie|ask|request|check with|send|share)\b|\b(?:confirmen?|verifiquen?|revisen?|aclaren?|informen?|expliquen?|comprueben?|faciliten?)\b|\bayude a (?:obtener|conseguir)`);
/** A question or an offer is not a missing fact. */
const QUESTION_OR_OFFER = /\?|\bpuedo (?:pedir|solicitar|consultar|preguntar)\b|\bsi (?:lo )?(?:quieres|prefieres|deseas|gustas|quiere|prefiere|desea|gusta)\b|\bi can (?:ask|request|check with)\b|\bif you (?:want|like|prefer|wish)\b/;
/** An agent who contacts the lead is a handoff unless a fact follows the verb. */
const CONTACT = /\b(llamar|escribir|contactar)\w*|\bwill (?:call|text|message|email|contact|reach out|write)\b|\b(?:call|text|message|email|contact|reach out to|write to|get back to) (?:you|the lead)\b/;
/** A confirmed visit is a booking, not a missing fact. */
const CONFIRMED_VISIT = /\bconfirm\w*\s+(?:la |tu |su |el |your |the |a )?(?:visita|cita|recorrido|visit|appointment|tour|viewing|showing)\b/;
const CONNECTORS = String.raw`así que|asi que|por lo que|sin embargo|no obstante|pero|y|aunque|so|but|and|though`;
/** The boundaries that end the person's clause: a mark, or a connector set off by spaces or commas. */
const BOUNDARY = new RegExp(String.raw`[;:,]|(?<=^|\s)(?:${CONNECTORS})(?=[\s,])`, 'giu');
const LEADING = new RegExp(String.raw`^[\s,;:]*(?:(?:${CONNECTORS})(?=[\s,])[\s,;:]*)?`, 'iu');
const TRAILING_CONNECTOR = new RegExp(String.raw`(?:^|[\s,;:])(?:${CONNECTORS})[\s,;:]*$`, 'iu');
/** "Sin embargo" and "no obstante" are not a negation. */
const NEGATION = /\b(?:no|not|sin|without|ni|neither|nor|never|nunca|nada|nothing|cannot|ningun\w*)\b|n't\b/;
const NEGATION_EXCEPTION = /\b(?:sin embargo|no obstante)\b/g;
/** Words that do not name a fact after a verb. */
const STOP = new Set(['you', 'your', 'the', 'for', 'with', 'and', 'para', 'con', 'las', 'los', 'del', 'que', 'por', 'una', 'uno', 'les', 'tus', 'sus']);
/** A bracketed media note such as "[Imagen]" is not the lead's text. */
const MEDIA = /^\[[^\]]*\]$/;
/** Abbreviations whose dot is not a sentence end; masked to a same-length dot leader before splitting. */
const ABBREV = /\b(av|avda|ave|blvd|dr|dra|sr|sra|mr|mrs|ms|st|col|int|esc|depto|dpto|num|núm|edif|mz|lt|fracc|pza|prol)\.(?=\s+[\p{L}\d])/giu;
const TRAILING = /[\s.;:,]+$/;
const MAX = 500;

/** The reply's statement that a fact is missing, or the lead's text when the reply names nothing. */
export function missingFact(reply: string, leadText: string): string | null {
  const spans = sentences(reply);
  const parts = new Set<string>();
  const add = (statement: string | null) => {
    const part = (statement ?? '').replace(TRAILING, '');
    if (part !== '') parts.add(part);
  };
  spans.forEach(({ text }, index) => {
    if (isMissingFact(text)) add(statementOf(spans, index, leadText));
  });
  if (parts.size === 0) spans.forEach((_, index) => add(askedStatement(spans, index)));
  const result = cut(join([...parts]).replace(/\s+/g, ' ').trim());
  return result === '' ? null : result;
}

function sentences(text: string): { text: string }[] {
  const masked = text.replace(ABBREV, (match) => `${match.slice(0, -1)}\u2024`);
  return sentenceSpans(masked).map(({ start, end }) => ({ text: text.slice(start, end).trim() }));
}

function isMissingFact(sentence: string): boolean {
  const text = folded(sentence);
  if (QUESTION_OR_OFFER.test(text) || CONFIRMED_VISIT.test(text) || !personMatch(sentence)) return false;
  const verb = VERB.exec(text);
  if (!verb) return false;
  return !CONTACT.test(text) || namesAfterVerb(text, verb);
}

/** The statement for a missing-fact sentence, by the fallback order; null when there is nothing to name. */
function statementOf(spans: { text: string }[], index: number, leadText: string): string | null {
  const sentence = spans[index]!.text;
  const remainder = remainderOf(sentence);
  if (remainder !== '') return remainder;
  const previous = index > 0 ? spans[index - 1]!.text : '';
  if (hasNegation(previous) && !/[?¿]/.test(previous)) return previous;
  const verb = VERB.exec(folded(sentence));
  if (verb && namesAfterVerb(folded(sentence), verb)) return sentence;
  const lead = leadText.trim();
  if (lead === '') return null;
  return MEDIA.test(lead) ? sentence : lead;
}

/**
 * The negative statement before a question or offer that asks a person to act ("¿quieres que un agente lo consulte?"):
 * the sentence before its question, else the previous sentence when it is not a question. Null when fewer than 2
 * meaningful words remain.
 */
function askedStatement(spans: { text: string }[], index: number): string | null {
  const sentence = spans[index]!.text;
  const text = folded(sentence);
  if (!QUESTION_OR_OFFER.test(text) || ![...sentence.matchAll(PERSON)].length || !ASK.test(text)) return null;
  const previous = index > 0 ? spans[index - 1]!.text : '';
  const candidates = [askedPrefix(sentence), /[?¿]/.test(previous) ? '' : previous];
  return candidates.find((candidate) => hasNegation(candidate) && meaningfulWords(candidate) >= 2) ?? null;
}

/**
 * The text before "¿"; without one, before the first ";" "," or ":" after a negation (English, or a missing "¿").
 * Empty when neither cut leaves a negation.
 */
function askedPrefix(sentence: string): string {
  const mark = sentence.lastIndexOf('¿');
  if (mark !== -1) return stripEnd(sentence.slice(0, mark));
  for (const cut of sentence.matchAll(/[;,:]/g)) {
    const head = sentence.slice(0, cut.index!);
    if (hasNegation(head)) return stripEnd(head);
  }
  return '';
}

/** The first person word that is not a relative clause's head. */
function personMatch(sentence: string): { index: number; end: number } | null {
  for (const match of sentence.matchAll(PERSON)) {
    const index = match.index!;
    const end = index + match[0].length;
    if (!RELATIVE.test(sentence.slice(end))) return { index, end };
  }
  return null;
}

/**
 * The sentence with only the person's clause cut out: from the nearest boundary before the person to the next one
 * after it (or the sentence end). Empty when fewer than 2 meaningful words remain.
 */
function remainderOf(sentence: string): string {
  const person = personMatch(sentence);
  if (!person) return '';
  const before = [...sentence.slice(0, person.index).matchAll(BOUNDARY)].at(-1);
  const head = stripEnd(sentence.slice(0, before ? before.index! : 0));
  const after = sentence.slice(person.end);
  const next = [...after.matchAll(BOUNDARY)][0];
  const tail = (next ? after.slice(next.index! + next[0].length) : '').replace(LEADING, '');
  const remainder = [head, tail].filter((part) => part !== '').join(', ').replace(TRAILING, '');
  return meaningfulWords(remainder) >= 2 ? remainder : '';
}

/** Drops trailing marks and connectors at a cut. */
function stripEnd(text: string): string {
  return text.replace(/[\s,;:]+$/, '').replace(TRAILING_CONNECTOR, '').replace(/[\s,;:]+$/, '');
}

function hasNegation(text: string): boolean {
  return NEGATION.test(folded(text).replace(NEGATION_EXCEPTION, ' '));
}

/** A fact follows the verb: a word of 3+ letters that is not a function word. */
function namesAfterVerb(text: string, verb: RegExpExecArray): boolean {
  const rest = text.slice(verb.index + verb[0].length);
  return (rest.match(/\p{L}{3,}/gu) ?? []).some((word) => !STOP.has(word));
}

/** Statements join with ". ", but no second mark after one that already ends with "?" or "!". */
function join(parts: string[]): string {
  return parts.reduce((text, part) => (text === '' ? part : `${text}${/[?!]$/.test(text) ? ' ' : '. '}${part}`), '');
}

/** Cuts to 500 characters at a word end. */
function cut(text: string): string {
  if (text.length <= MAX || text.charAt(MAX) === ' ') return text.slice(0, MAX).replace(TRAILING, '');
  const head = text.slice(0, MAX);
  const at = head.lastIndexOf(' ');
  return (at > 0 ? head.slice(0, at) : head).replace(TRAILING, '');
}

function meaningfulWords(text: string): number {
  return (folded(text).match(/\p{L}{3,}/gu) ?? []).length;
}

function folded(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[\u2018\u2019\u00b4`]/g, "'");
}
