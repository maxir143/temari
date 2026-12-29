/**
 * Price guard: money amounts written in assistant text and the amounts no source in
 * the run backs (docs/domains/assistant.md).
 *
 * shortcut: amounts the assistant writes in words are not detected (voice), add word-number parsing to reply reads when voice replies quote prices.
 */

export type MoneyAmount = {
  /** Normalized amount in currency units (scale applied). */
  value: number;
  /** Step of the last written digit after scale (1 for whole pesos, 0.01 for cents, 100000 for 4.5 millones). */
  precision: number;
  /** The matched amount as written, including its scale when present. */
  text: string;
};

type ParsedNumber = { value: number; decimals: number };
type Scale = { exponent: number; length: number; strength: 'strong' | 'weak' };

type WrittenAmount = MoneyAmount & {
  start: number;
  end: number;
  prefixStart: number;
  tailEnd: number;
  ownCurrency: boolean;
  currency: boolean;
  ownScale: Scale | null;
  scale: Scale | null;
  unscaledValue: number;
  unscaledDecimals: number;
  raw: string;
  unitAfter: boolean;
  percentAfter: boolean;
  excluded: boolean;
  idLike: boolean;
  idContext: boolean;
  isYear: boolean;
};

const GAP = String.raw`[ \t]*(?:\r?\n[ \t]*)?`;
const NUMBER_PATTERN = String.raw`\d{1,3}(?:[.,'’´]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?`;
const NUMBER_AT = new RegExp(`^(?:${NUMBER_PATTERN})(?!\\d|[.,]\\d)`, 'u');
const CURRENCY_PREFIX = new RegExp(
  `(?:(?:US)?[$€]|(?<![\\p{L}])(?:MXN|USD|EUR)|(?<![\\p{L}])(?:pesos?|d[oó]lar(?:es)?|euros?|dollars?))${GAP}$`,
  'iu',
);
const CURRENCY_AFTER = new RegExp(
  `^${GAP}(?:de${GAP})?(?:€|(?:MXN|USD|EUR)(?![\\p{L}])|(?:pesos?|d[oó]lar(?:es)?|euros?|dollars?)(?![\\p{L}])|\\$(?![\\s]*\\d))`,
  'iu',
);
const CONNECTOR_GAP = new RegExp(`^${GAP}(?:al|a|y|e|to|and|-|–|—)${GAP}$`, 'iu');
const UNIT_AFTER = new RegExp(
  `^${GAP}(?:(?:de|por)${GAP})?(?:m2|m²|mm2|mm²|metros?(?:${GAP}cuadrados?)?|hect[aá]reas?|km2|km²|km|kms?|kil[oó]metros?|kg|kilos?|gramos?|personas?|habitantes?|a[nñ]os?|meses?|semanas?|d[ií]as?|horas?|hrs?|minutos?|segundos?|rec[aá]maras?|habitaciones?|ba[nñ]os?|piezas?|unidades?|pisos?|niveles?|estacionamientos?|cajones?|bedrooms?|bathrooms?|rooms?|units?|people|years?|days?|hours?|minutes?)(?![\\p{L}])`,
  'iu',
);
const PERCENT_AFTER = new RegExp(`^${GAP}(?:%|por${GAP}ciento|percent)`, 'iu');
const PRICE_CONTEXT = /(?:precio|price|precios?|prices?|cuesta|cuestan|costo|cost[oa]s?|costs?|vale|valen|sale|sales|valor|presupuesto|budget|enganche|down[ \t]+payment|mensualidad|renta|arriendo|rent|rents|alquiler|tarifa|fee|fees|deposit|dep[oó]sito|pago|payment)/iu;
const ID_CONTEXT = /(?:\b(?:id|identificador|folio|ref|referencia|c[oó]digo(?:\s+postal)?|c\.?\s?p\.?|code|no\.?|n[uú]mero|#)\s*(?:(?:es|:|#)\s*)*)$/iu;
const FROM_TO_GAP = new RegExp(`^${GAP}(?:a|al|to|hasta)${GAP}$`, 'iu');
const FROM_BEFORE = new RegExp(`(?<![\\p{L}])(?:de|from|desde)${GAP}$`, 'iu');

function parseToken(raw: string): ParsedNumber | null {
  if (/['’´]/u.test(raw)) {
    // An apostrophe groups thousands: a last group of three digits is grouping too, any other tail is decimals.
    const decimalIndex = Math.max(raw.lastIndexOf('.'), raw.lastIndexOf(','));
    const tail = decimalIndex < 0 ? '' : raw.slice(decimalIndex + 1);
    const decimal = tail.length > 0 && tail.length !== 3;
    const integer = (decimal ? raw.slice(0, decimalIndex) : raw).replace(/\D/g, '');
    const value = Number(decimal ? `${integer}.${tail}` : integer);
    return Number.isFinite(value) ? { value, decimals: decimal ? tail.length : 0 } : null;
  }
  const dots = (raw.match(/\./g) ?? []).length;
  const commas = (raw.match(/,/g) ?? []).length;
  if (dots > 0 && commas > 0) {
    const decimalIndex = Math.max(raw.lastIndexOf('.'), raw.lastIndexOf(','));
    const grouping = raw[decimalIndex] === '.' ? ',' : '.';
    const integer = raw.slice(0, decimalIndex).replaceAll(grouping, '');
    const fraction = raw.slice(decimalIndex + 1);
    const value = Number(`${integer}.${fraction}`);
    return Number.isFinite(value) ? { value, decimals: fraction.length } : null;
  }
  const separator = dots > 0 ? '.' : commas > 0 ? ',' : null;
  if (separator === null) {
    const value = Number(raw);
    return Number.isFinite(value) ? { value, decimals: 0 } : null;
  }
  const parts = raw.split(separator);
  if (parts.length > 2) {
    const value = Number(parts.join(''));
    return Number.isFinite(value) ? { value, decimals: 0 } : null;
  }
  const [integer = '', fraction = ''] = parts;
  // A single separator before exactly three digits is grouping ("4,500", "4.500"), except "0.500".
  const grouping = fraction.length === 3 && integer.length <= 3 && Number(integer) !== 0;
  const value = grouping ? Number(`${integer}${fraction}`) : Number(`${integer}.${fraction}`);
  if (!Number.isFinite(value)) return null;
  return { value, decimals: grouping ? 0 : fraction.length };
}

// Number words (Spanish and English, accents optional) that can form one cardinal phrase.
const SMALL_WORDS: Record<string, number> = {
  cero: 0, zero: 0, un: 1, uno: 1, una: 1, one: 1,
  dos: 2, two: 2, tres: 3, three: 3, cuatro: 4, four: 4, cinco: 5, five: 5,
  seis: 6, six: 6, siete: 7, seven: 7, ocho: 8, eight: 8, nueve: 9, nine: 9,
  diez: 10, ten: 10, once: 11, eleven: 11, doce: 12, twelve: 12, trece: 13, thirteen: 13,
  catorce: 14, fourteen: 14, quince: 15, fifteen: 15, dieciseis: 16, sixteen: 16,
  diecisiete: 17, seventeen: 17, dieciocho: 18, eighteen: 18, diecinueve: 19, nineteen: 19,
  veinte: 20, twenty: 20, veintiun: 21, veintiuno: 21, veintiuna: 21, veintidos: 22,
  veintitres: 23, veinticuatro: 24, veinticinco: 25, veintiseis: 26, veintisiete: 27,
  veintiocho: 28, veintinueve: 29, treinta: 30, thirty: 30, cuarenta: 40, forty: 40,
  cincuenta: 50, fifty: 50, sesenta: 60, sixty: 60, setenta: 70, seventy: 70,
  ochenta: 80, eighty: 80, noventa: 90, ninety: 90,
  cien: 100, ciento: 100, doscientos: 200, doscientas: 200, trescientos: 300, trescientas: 300,
  cuatrocientos: 400, cuatrocientas: 400, quinientos: 500, quinientas: 500,
  seiscientos: 600, seiscientas: 600, setecientos: 700, setecientas: 700,
  ochocientos: 800, ochocientas: 800, novecientos: 900, novecientas: 900,
};
const SCALE_WORDS: Record<string, number> = {
  mil: 1_000, thousand: 1_000, millon: 1_000_000, millones: 1_000_000,
  million: 1_000_000, millions: 1_000_000,
};
const HALF_WORDS = ['medio', 'media', 'half'];
const ACCENT_CLASS: Record<string, string> = { a: '[aá]', e: '[eé]', i: '[ií]', o: '[oó]', u: '[uúü]' };
const NUMBER_WORD_ALTERNATIVES = [...Object.keys(SMALL_WORDS), ...Object.keys(SCALE_WORDS), 'hundred', ...HALF_WORDS]
  .sort((a, b) => b.length - a.length)
  .map((word) => word.replace(/[aeiou]/g, (vowel) => ACCENT_CLASS[vowel]!));
const NUMBER_WORD = String.raw`(?:${NUMBER_WORD_ALTERNATIVES.join('|')}|a(?=[ \t]+(?:thousand|hundred|million|millions|half)(?![\p{L}])))`;
// A run of number words (or leading digits) that is not part of a longer word, a decimal or the scale of a number.
const NUMBER_WORD_RUN = new RegExp(
  String.raw`(?<![\p{L}\p{N}.,])(?<!\d[ \t]*)(?:\d+(?![.,]\d)|${NUMBER_WORD})(?:(?:[ \t]+|[ \t]*-[ \t]*)(?:(?:y|and)[ \t]+)?${NUMBER_WORD})*(?![\p{L}\p{N}])`,
  'giu',
);

type WordPiece = { kind: 'small' | 'hundred' | 'scale' | 'half'; value: number };

function wordPiece(word: string): WordPiece | null {
  if (/^\d+$/.test(word)) return { kind: 'small', value: Number(word) };
  if (Object.hasOwn(SMALL_WORDS, word)) return { kind: 'small', value: SMALL_WORDS[word]! };
  if (Object.hasOwn(SCALE_WORDS, word)) return { kind: 'scale', value: SCALE_WORDS[word]! };
  if (word === 'hundred') return { kind: 'hundred', value: 100 };
  if (HALF_WORDS.includes(word)) return { kind: 'half', value: 0.5 };
  return null;
}

/** The cardinal a run of number words writes (0 to 999,999,999, "y medio" halves), or null when it does not parse. */
function cardinalValue(run: string): number | null {
  const words = run.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[ \t-]+/);
  const pieces: WordPiece[] = [];
  for (const [index, word] of words.entries()) {
    if (word === 'y' || word === 'and') continue;
    // "a" is only an article before "half" or an English scale; "half a million" drops it.
    if (word === 'a' && (words[index - 1] === 'half' || words[index + 1] === 'half')) continue;
    const piece = word === 'a' ? { kind: 'small' as const, value: 1 } : wordPiece(word);
    if (!piece) return null;
    pieces.push(piece);
  }
  let total = 0;
  let group = 0;
  let hasGroup = false;
  let ceiling = Infinity; // the next small piece must stay below this
  let scale = Infinity; // the next scale word must stay below the last one
  let sawScale = false;
  let halfAfterScale = false;
  for (const [index, piece] of pieces.entries()) {
    if (halfAfterScale) return null;
    if (piece.kind === 'small') {
      if (piece.value <= 0 || piece.value >= ceiling) return null;
      group += piece.value;
      hasGroup = true;
      ceiling = piece.value >= 100 ? 100 : piece.value >= 20 && piece.value % 10 === 0 ? 10 : 1;
    } else if (piece.kind === 'hundred') {
      if (hasGroup) {
        if (group >= 10 || !Number.isInteger(group)) return null;
        group *= 100;
      } else {
        if (total > 0) return null;
        group = 100;
        hasGroup = true;
      }
      ceiling = 100;
    } else if (piece.kind === 'scale') {
      if (piece.value >= scale) return null;
      if (!hasGroup) {
        if (total > 0) return null;
        group = 1;
        hasGroup = true;
      }
      total += group * piece.value;
      group = 0;
      hasGroup = false;
      scale = piece.value;
      ceiling = 1_000;
      sawScale = true;
    } else if (pieces[index + 1]?.kind === 'scale') {
      // "medio millón", "dos y medio millones"
      if (hasGroup && !Number.isInteger(group)) return null;
      group += 0.5;
      hasGroup = true;
    } else {
      // "millón y medio": half of the last scale, nothing after it
      if (hasGroup || !sawScale) return null;
      total += scale / 2;
      halfAfterScale = true;
    }
  }
  if (!sawScale) return null;
  if (hasGroup) total += group;
  return Number.isInteger(total) && total > 0 && total <= 999_999_999 ? total : null;
}

/** Rewrites number words of a source or lead text to digits ("un millón" to 1000000); other text stays as is. */
const DIGITS_WITH_SCALE = /^\d+[ \t]+(?:mil|thousand|mill[oó]n(?:es)?|millions?)$/iu;

function numberWordsToDigits(text: string): string {
  return text.replace(NUMBER_WORD_RUN, (run) => {
    // "3 millones" already reads as money; rewriting it would lose a scale shared with "2.5 a 3 millones".
    if (DIGITS_WITH_SCALE.test(run)) return run;
    const value = cardinalValue(run);
    return value === null ? run : String(value);
  });
}

function gapLength(rest: string): number {
  return new RegExp(`^${GAP}`, 'u').exec(rest)?.[0].length ?? 0;
}

function scaleAfter(rest: string): Scale | undefined {
  const lead = gapLength(rest);
  const body = rest.slice(lead);
  const strong = /^(?:mill[oó]n(?:es)?|millions?|mill\.?|mdp|mdd)(?![\p{L}])/iu.exec(body);
  if (strong) return { exponent: 6, length: lead + strong[0].length, strength: 'strong' };
  // Capitals only: lowercase "mm" is millimetres, and "MM2" is an area.
  const million = /^(?:MM(?![\p{L}\p{N}])|M(?![\p{L}]))/u.exec(body);
  if (million) return { exponent: 6, length: lead + million[0].length, strength: 'strong' };
  const thousand = /^(?:mil|k)(?![\p{L}])/iu.exec(body);
  if (thousand) return { exponent: 3, length: lead + thousand[0].length, strength: 'weak' };
  return undefined;
}

function prefixLength(before: string): number {
  return CURRENCY_PREFIX.exec(before)?.[0].length ?? 0;
}

function suffixLength(after: string): number {
  return CURRENCY_AFTER.exec(after)?.[0].length ?? 0;
}

type Span = { start: number; end: number };

function findExcludedSpans(text: string): Span[] {
  const spans: Span[] = [];
  const add = (pattern: RegExp): void => {
    for (const match of text.matchAll(pattern)) {
      if (match.index !== undefined) {
        spans.push({ start: match.index, end: match.index + match[0].length });
      }
    }
  };
  add(/https?:\/\/[^\s"'<>()]+|www\.[^\s"'<>()]+/giu);
  add(/\b(?:[a-z0-9-]+\.)+(?:com|mx|es|org|net|io|co|dev|app|site|info)(?:\/[^\s"'<>()]*)?/giu);
  add(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu);
  add(/\d{4}-\d{1,2}-\d{1,2}(?:[Tt ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:?\d{2})?)?/gu);
  add(/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/gu);
  add(/\b\d{1,2}:\d{2}(?::\d{2})?(?:[ \t]*[ap]\.?m\.?)?/giu);
  add(/(?<![\p{L}\p{N}])\+\s?\d[\d \t().-]{4,}\d/gu);
  add(/\b(?:tel(?:[eé]fono)?|phone|whatsapp|celular|m[oó]vil|cel)\b[^\d\n]{0,20}(?:\+?\d[\d \t().-]{4,}\d)/giu);
  return spans;
}

function inSpan(spans: readonly Span[], start: number, end: number): boolean {
  return spans.some((span) => span.start < end && span.end > start);
}

function compoundAfter(text: string, first: {
  scale: Scale | undefined;
  end: number;
  value: number;
  precision: number;
  strength: Scale['strength'] | undefined;
}): {
  end: number;
  value: number;
  precision: number;
  strength: Scale['strength'] | undefined;
} {
  let { end, value, precision, strength } = first;
  let exponent = first.scale?.exponent ?? 0;
  if (!first.scale || exponent === 0) return { end, value, precision, strength };
  while (true) {
    const gap = gapLength(text.slice(end));
    const nextStart = end + gap;
    const nextRaw = NUMBER_AT.exec(text.slice(nextStart))?.[0];
    if (!nextRaw) break;
    const parsed = parseToken(nextRaw);
    if (!parsed) break;
    const nextEnd = nextStart + nextRaw.length;
    const nextScale = scaleAfter(text.slice(nextEnd));
    const nextExponent = nextScale?.exponent ?? 0;
    if (nextExponent >= exponent) break;
    if (UNIT_AFTER.test(text.slice(nextEnd + (nextScale?.length ?? 0)))) break;
    value += parsed.value * 10 ** nextExponent;
    precision = 10 ** (nextExponent - parsed.decimals);
    strength = strength === 'strong' || nextScale?.strength === 'strong' ? 'strong' : strength;
    end = nextEnd + (nextScale?.length ?? 0);
    exponent = nextExponent;
    if (exponent === 0) break;
  }
  return { end, value, precision, strength };
}

function readAmounts(text: string): WrittenAmount[] {
  const spans = findExcludedSpans(text);
  const amounts: WrittenAmount[] = [];
  const numberRe = new RegExp(`(?<![\\p{N}])(?:${NUMBER_PATTERN})`, 'gu');
  let match: RegExpExecArray | null;
  while ((match = numberRe.exec(text)) !== null) {
    const raw = match[0];
    const start = match.index;
    const end = start + raw.length;
    const before = text.slice(0, start);
    const wordBefore = /([\p{L}]+)$/u.exec(before)?.[1];
    if (wordBefore && !/^(?:MXN|USD|EUR)$/iu.test(wordBefore)) continue;
    const parsed = parseToken(raw);
    if (!parsed) continue;
    const firstScale = scaleAfter(text.slice(end));
    const initialEnd = end + (firstScale?.length ?? 0);
    const compounded = compoundAfter(text, {
      scale: firstScale,
      end: initialEnd,
      value: parsed.value * 10 ** (firstScale?.exponent ?? 0),
      precision: 10 ** ((firstScale?.exponent ?? 0) - parsed.decimals),
      strength: firstScale?.strength,
    });
    const amountEnd = compounded.end;
    const prefixLen = prefixLength(before);
    const prefixStart = start - prefixLen;
    const suffixLen = suffixLength(text.slice(amountEnd));
    const tailEnd = amountEnd + suffixLen;
    const rest = text.slice(amountEnd);
    const unitAfter = UNIT_AFTER.test(rest);
    const percentAfter = PERCENT_AFTER.test(rest);
    const ownCurrency = prefixLen > 0 || suffixLen > 0;
    const after = text.slice(amountEnd);
    const idLike = /^[\p{L}]/u.test(after)
      && suffixLen === 0
      && !unitAfter
      && !percentAfter;
    const rawDigits = raw.replace(/\D/g, '');
    const idContext = !ownCurrency
      && !firstScale
      && (ID_CONTEXT.test(before.slice(-48)) || (/^\d+$/.test(raw) && rawDigits.length >= 10));
    const isYear = !ownCurrency
      && !firstScale
      && parsed.decimals === 0
      && /^\d{4}$/.test(raw)
      && parsed.value >= 1900
      && parsed.value <= 2100;
    const scale = firstScale && compounded.strength
      ? { ...firstScale, strength: compounded.strength }
      : firstScale ?? null;
    amounts.push({
      value: compounded.value,
      precision: compounded.precision,
      text: text.slice(start, amountEnd),
      start,
      end: amountEnd,
      prefixStart,
      tailEnd,
      ownCurrency,
      currency: ownCurrency,
      ownScale: firstScale ?? null,
      scale,
      unscaledValue: parsed.value,
      unscaledDecimals: parsed.decimals,
      raw,
      unitAfter,
      percentAfter,
      excluded: inSpan(spans, start, amountEnd),
      idLike,
      idContext,
      isYear,
    });
    // The compound already consumed the following number tokens.
    numberRe.lastIndex = Math.max(numberRe.lastIndex, amountEnd);
  }
  shareRanges(amounts, text);
  return amounts;
}

function shareRanges(amounts: WrittenAmount[], text: string): void {
  let index = 0;
  while (index < amounts.length) {
    let last = index;
    while (last + 1 < amounts.length) {
      const gap = text.slice(amounts[last]!.tailEnd, amounts[last + 1]!.prefixStart);
      if (!CONNECTOR_GAP.test(gap)) break;
      last += 1;
    }
    if (last > index) shareGroup(amounts.slice(index, last + 1));
    index = last + 1;
  }
}

function shareGroup(group: WrittenAmount[]): void {
  if (group.some((amount) => amount.ownCurrency)) {
    for (const amount of group) amount.currency = true;
  }
  for (let index = group.length - 2; index >= 0; index -= 1) {
    const first = group[index]!;
    const second = group[index + 1]!;
    const scale = second.scale;
    if (first.ownScale || first.unscaledValue >= 1000 || !scale) continue;
    first.scale = scale;
    first.value = first.unscaledValue * 10 ** scale.exponent;
    first.precision = 10 ** (scale.exponent - first.unscaledDecimals);
  }
}

function sentenceAround(text: string, start: number, end: number): string {
  const isDigit = (char: string | undefined): boolean => char !== undefined && /\d/u.test(char);
  let left = start;
  while (left > 0) {
    const char = text[left - 1];
    if (char === '\n' || char === '!' || char === '?' || char === ';') break;
    if (char === '.' && !(isDigit(text[left - 2]) && isDigit(text[left]))) break;
    left -= 1;
  }
  let right = end;
  while (right < text.length) {
    const char = text[right];
    if (char === '\n' || char === '!' || char === '?' || char === ';') break;
    if (char === '.' && !(isDigit(text[right - 1]) && isDigit(text[right + 1]))) break;
    right += 1;
  }
  return text.slice(left, right);
}

function hasPriceContext(text: string, amount: WrittenAmount): boolean {
  return PRICE_CONTEXT.test(sentenceAround(text, amount.start, amount.end));
}

/** True when the amount sits inside a question sentence of the reply. */
function inQuestion(text: string, amount: WrittenAmount): boolean {
  const isDigit = (char: string | undefined): boolean => char !== undefined && /\d/u.test(char);
  let left = amount.start;
  while (left > 0) {
    const char = text[left - 1];
    if (char === '\n' || char === '!' || char === '?' || char === ';') break;
    if (char === '.' && !(isDigit(text[left - 2]) && isDigit(text[left]))) break;
    left -= 1;
  }
  let right = amount.end;
  let closesQuestion = false;
  while (right < text.length) {
    const char = text[right];
    if (char === '\n' || char === '!' || char === ';') break;
    if (char === '?') {
      closesQuestion = true;
      break;
    }
    if (char === '.' && !(isDigit(text[right - 1]) && isDigit(text[right + 1]))) break;
    right += 1;
  }
  if (!closesQuestion) return false;
  const before = text.slice(left, amount.start);
  const segment = text.slice(left, right);
  return before.includes('¿') || !segment.includes('¿');
}

function isReplyMoney(text: string, amount: WrittenAmount): boolean {
  if (amount.excluded || amount.percentAfter || amount.idLike || amount.idContext || amount.isYear) return false;
  if (amount.currency) return true;
  if (amount.unitAfter) return false;
  const strength = amount.scale?.strength;
  if (strength === 'strong') return true;
  if (strength === 'weak') return hasPriceContext(text, amount);
  if (amount.value >= 100_000) return true;
  return amount.value >= 1_000 && hasPriceContext(text, amount);
}

function isFreeTextMoney(text: string, amount: WrittenAmount): boolean {
  if (isReplyMoney(text, amount)) return true;
  if (amount.excluded || amount.percentAfter || amount.idLike || amount.idContext || amount.isYear) return false;
  if (amount.currency || amount.unitAfter) return false;
  return amount.value >= 1_000;
}

/** Every money amount written in a text, in order of appearance. */
export function moneyAmounts(text: string): MoneyAmount[] {
  return readAmounts(text)
    .filter((amount) => isReplyMoney(text, amount))
    .map(({ value, precision, text: written }) => ({ value, precision, text: written }));
}

function freeTextValues(source: string): number[] {
  const text = numberWordsToDigits(source);
  return readAmounts(text)
    .filter((amount) => isFreeTextMoney(text, amount))
    .map((amount) => amount.value);
}

function standaloneValues(lead: string): number[] {
  return readAmounts(numberWordsToDigits(lead))
    .filter((amount) =>
      !amount.excluded
      && !amount.idLike
      && !amount.idContext
      && !amount.isYear
      && !amount.unitAfter
      && !amount.percentAfter)
    .map((amount) => amount.value);
}

/** True when a lead text writes the amount as a standalone number, or in thousands or millions. */
export function leadWroteAmount(texts: readonly string[], amount: number): boolean {
  if (!Number.isFinite(amount)) return false;
  const targets = [amount, amount / 1_000, amount / 1_000_000];
  return texts.some((text) =>
    standaloneValues(text).some((written) =>
      targets.some((target) => Math.abs(written - target) <= Math.abs(target) * 1e-9 + 1e-9)));
}

function onlyNumber(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = NUMBER_AT.exec(trimmed);
  if (!match || match[0].length !== trimmed.length) return null;
  return parseToken(trimmed)?.value ?? null;
}

function keyTokens(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const HOST_EXCLUDED_TOKENS = new Set([
  'id', 'ids', 'uuid', 'identifier', 'ref', 'refs', 'reference', 'folio', 'sku', 'code',
  'area', 'areas', 'size', 'sizes', 'surface', 'm2', 'sqm', 'sqft', 'meters', 'metros',
  'square', 'width', 'height', 'length', 'dimension', 'dimensions', 'built', 'lot',
  'coord', 'coords', 'coordinate', 'coordinates', 'lat', 'latitude', 'lng', 'lon',
  'longitude', 'geolocation', 'geo',
  'date', 'dates', 'year', 'years', 'month', 'day', 'days', 'time', 'times', 'timestamp',
  'at', 'created', 'updated', 'expires', 'started', 'ended', 'hour', 'minute', 'second',
  'phone', 'telefono', 'telephone', 'tel', 'mobile', 'cel', 'celular', 'whatsapp',
  'bedroom', 'bedrooms', 'recamara', 'recamaras', 'habitacion', 'habitaciones',
  'bath', 'baths', 'bathroom', 'bathrooms', 'bano', 'banos', 'room', 'rooms', 'bed', 'beds',
  'guests', 'personas', 'people', 'capacity', 'occupancy',
]);

function isExcludedKey(key: string): boolean {
  return keyTokens(key).some((token) => HOST_EXCLUDED_TOKENS.has(token));
}

const TEMARI_SKIP_TOKENS = new Set([
  'id', 'ids', 'uuid', 'parent', 'project', 'ref', 'refs', 'source',
  'specs', 'spec', 'area', 'areas', 'size', 'sizes', 'surface',
  'coord', 'coords', 'coordinate', 'coordinates', 'lat', 'latitude', 'lng', 'lon', 'longitude',
  'url', 'href', 'media_count', 'units', 'total', 'available',
  'date', 'year', 'month', 'day', 'time', 'created', 'updated', 'delivery',
  'phone', 'telefono', 'tel', 'email',
]);

function isTemariSkippedKey(key: string): boolean {
  return keyTokens(key).some((token) => TEMARI_SKIP_TOKENS.has(token));
}

function isPriceKey(key: string): boolean {
  const tokens = keyTokens(key);
  return tokens.includes('price') || tokens.includes('amount');
}

export type PriceSources = {
  addTemariRead(value: unknown): void;
  addHostTool(value: unknown): void;
  addFreeText(value: unknown): void;
  /** Chat history: an old price in it backs nothing when it is the old amount of a change. */
  addHistory(value: unknown): void;
  addLeadText(text: string): void;
  addQualifiedBudget(value: number, inboundTexts: readonly string[]): void;
  /**
   * The price steps of one home and operation, oldest first: the present amount is current;
   * every replaced amount backs nothing from chat history, only "de X a Y" to the present one.
   */
  addPriceSteps(steps: ReadonlyArray<{ from: number | null; to: number | null }>): void;
  unbacked(text: string): MoneyAmount[];
};

export function createPriceSources(): PriceSources {
  const values: number[] = [];
  const historyValues: number[] = [];
  const leadTexts: string[] = [];
  const pairs: Array<{ from: number; to: number | null }> = [];
  const replaced: number[] = [];

  function addNumber(value: number): void {
    if (Number.isFinite(value)) values.push(value);
  }

  function collectFreeText(value: unknown): void {
    if (value === null || value === undefined) return;
    if (typeof value === 'string') {
      for (const amount of freeTextValues(value)) addNumber(amount);
      return;
    }
    if (typeof value === 'number') {
      if (Math.abs(value) >= 1_000) addNumber(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) collectFreeText(item);
      return;
    }
    if (typeof value === 'object') {
      for (const item of Object.values(value)) collectFreeText(item);
    }
  }

  function addHostString(value: string): void {
    try {
      const parsed: unknown = JSON.parse(value.trim());
      if (typeof parsed === 'number') {
        addNumber(parsed);
        return;
      }
      if (typeof parsed === 'object' && parsed !== null) {
        collectHostJson(parsed);
        return;
      }
      if (typeof parsed === 'string') {
        addHostString(parsed);
        return;
      }
    } catch {
      // Not JSON: read it as free text.
    }
    const numeric = onlyNumber(value);
    if (numeric !== null) {
      addNumber(numeric);
      return;
    }
    collectFreeText(value);
  }

  function collectHostJson(value: unknown): void {
    if (value === null || value === undefined) return;
    if (typeof value === 'number') {
      addNumber(value);
      return;
    }
    if (typeof value === 'string') {
      addHostString(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) collectHostJson(item);
      return;
    }
    if (typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (isExcludedKey(key)) continue;
      collectHostJson(item);
    }
  }

  function collectTemari(value: unknown, key: string | null): void {
    if (value === null || value === undefined) return;
    if (typeof value === 'number') {
      if (key !== null && isPriceKey(key)) addNumber(value);
      return;
    }
    if (typeof value === 'string') {
      if (key !== null && isPriceKey(key)) {
        const numeric = onlyNumber(value);
        if (numeric !== null) {
          addNumber(numeric);
          return;
        }
      }
      collectFreeText(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) collectTemari(item, key);
      return;
    }
    if (typeof value !== 'object') return;
    for (const [childKey, item] of Object.entries(value)) {
      if (isTemariSkippedKey(childKey)) continue;
      collectTemari(item, childKey);
    }
  }

  return {
    addTemariRead(value: unknown): void {
      collectTemari(value, null);
    },
    addHostTool(value: unknown): void {
      if (typeof value === 'string') addHostString(value);
      else collectHostJson(value);
    },
    addFreeText(value: unknown): void {
      collectFreeText(value);
    },
    addHistory(value: unknown): void {
      // The numbers this text gives move to the history list.
      const before = values.length;
      collectFreeText(value);
      historyValues.push(...values.splice(before));
    },
    addLeadText(text: string): void {
      leadTexts.push(text);
    },
    addQualifiedBudget(value: number, inboundTexts: readonly string[]): void {
      if (leadWroteAmount(inboundTexts, value)) addNumber(value);
    },
    addPriceSteps(steps): void {
      const present = steps.at(-1)?.to ?? null;
      if (present !== null) addNumber(present);
      for (const step of steps) {
        if (step.from === null) continue;
        pairs.push({ from: step.from, to: present });
        if (step.from !== present) replaced.push(step.from);
      }
    },
    unbacked(text: string): MoneyAmount[] {
      const amounts = readAmounts(text).filter((amount) => isReplyMoney(text, amount));
      return amounts
        .filter((amount, index) => !backed(text, amounts, index))
        .map(({ value, precision, text: written }) => ({ value, precision, text: written }));
    },
  };

  /** An old change amount is backed only inside "de X a Y" with the change's new amount. */
  function backed(text: string, amounts: WrittenAmount[], index: number): boolean {
    const amount = amounts[index]!;
    if (values.some((value) => roundsTo(value, amount))) return true;
    if (replaced.some((value) => roundsTo(value, amount))) {
      return fromTo(text, amounts, index);
    }
    return historyValues.some((value) => roundsTo(value, amount))
      || (inQuestion(text, amount) && leadWroteAmount(leadTexts, amount.value));
  }

  function fromTo(text: string, amounts: WrittenAmount[], index: number): boolean {
    const amount = amounts[index]!;
    const next = amounts[index + 1];
    if (next === undefined) return false;
    if (!FROM_TO_GAP.test(text.slice(amount.tailEnd, next.prefixStart))) return false;
    if (!FROM_BEFORE.test(text.slice(0, amount.prefixStart))) return false;
    return pairs.some((pair) =>
      pair.to !== null && roundsTo(pair.from, amount) && roundsTo(pair.to, next));
  }
}

function roundsTo(source: number, amount: MoneyAmount): boolean {
  const step = amount.precision;
  const rounded = step >= 1
    ? Math.round(source / step) * step
    : Math.round(source * (1 / step)) / (1 / step);
  const tolerance = step / 1_000_000 + Math.abs(amount.value) * 1e-12;
  return Math.abs(rounded - amount.value) <= tolerance;
}

/** Money amounts in a text that no source text backs at the precision written. */
export function unbackedPrices(text: string, sources: readonly string[]): MoneyAmount[] {
  const collector = createPriceSources();
  for (const source of sources) {
    const trimmed = source.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) collector.addHostTool(source);
    else collector.addFreeText(source);
  }
  return collector.unbacked(text);
}
