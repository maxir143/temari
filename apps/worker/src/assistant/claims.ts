/**
 * Unbacked-claim detector: maps reply text to the actions it claims and reports the ones
 * this run did not execute (docs/domains/assistant.md). Patterns come from real legacy
 * replies the old guard caught (evals/data/phantom_claims.jsonl).
 *
 * shortcut: Spanish and English phrase patterns; move to a structured reply (text + claims[]) when a
 * model slot supports it reliably.
 */

export type ClaimedAction = 'booked' | 'rescheduled' | 'cancelled' | 'handed_off' | 'sent' | 'opted_out';

/** What the run actually did, from successful tool results. */
export type RunActions = {
  booked: boolean;
  rescheduled?: boolean;
  cancelled?: boolean;
  handedOff: boolean;
  optedOut: boolean;
  sent: boolean;
};

// JS \b is ASCII-only ("mandé\b" never matches); this boundary treats accented letters as letters.
const B = String.raw`(?:(?<=[\p{L}\p{N}])(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?=[\p{L}\p{N}]))`;
const re = (source: string) => new RegExp(source.replaceAll(String.raw`\b`, B), 'iu');

const VISIT = String.raw`(?:cita|visita|recorrido|llamada|videollamada|reuni[oó]n)`;
const PERSON = String.raw`(?:asesor|asesora|agente|ejecutiv[oa]|compañer[oa]|especialista|equipo|corredor|broker)`;
const WEEKDAY = String.raw`(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|mañana)`;
const FILES = String.raw`(?:fotos?|im[aá]genes|videos?|brochure|ficha|pdf|archivos?|documentos?|planos?|enlaces?|links?|cotizaci[oó]n)`;

const EN_VISIT = String.raw`(?:visit|viewing|appointment|showing|(?<!virtual\s)tour|call)`;
const EN_PERSON = String.raw`(?:(?:an?|our|the)\s+(?:agent|advisor|colleague)|someone from our team)`;
const EN_WEEKDAY = String.raw`(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow)`;
const EN_FILES = String.raw`(?:photos?|pictures?|images?|videos?|brochure|pdf|files?|documents?|floor plans?|links?)`;
const EN_HAVE = String.raw`(?:['’]ve|\s+have)?(?:\s+just)?`;

const PATTERNS: Record<ClaimedAction, RegExp[]> = {
  booked: [
    re(String.raw`\b(?:agend[eé]|reserv[eé]|registr[eé]|confirm[eé]|apart[eé]|program[eé])\b[^.!\n]{0,40}\b${VISIT}\b`),
    re(String.raw`\b${VISIT}\b[^.!\n]{0,40}\b(?:qued[oó]|queda|est[aá]|ha quedado)\s+(?:agendad|confirmad|reservad|registrad|programad)[ao]\b`),
    re(String.raw`\b${VISIT}\s+(?:agendad|confirmad|reservad|registrad|programad)[ao]\b`),
    re(String.raw`\bnos vemos (?:el |este |esta )?${WEEKDAY}\b`),
    re(String.raw`\bI${EN_HAVE}\s+(?:booked|scheduled|reserved|confirmed|set up|arranged)\b[^.!\n]{0,40}\b${EN_VISIT}\b`),
    re(String.raw`\byour\s+${EN_VISIT}\b[^.!\n]{0,40}?\b(?:is|has been|was)\s+(?:booked|scheduled|confirmed|set)\b`),
    re(String.raw`\b${EN_VISIT}\s+booked\b`),
    re(String.raw`\byou(?:['’]re|\s+are)\s+booked\b`),
    re(String.raw`\ball (?:set|booked) for ${EN_WEEKDAY}\b`),
    re(String.raw`\bI${EN_HAVE}\s+(?:booked|scheduled|reserved)\s+you\s+in\b`),
    re(String.raw`\bsee you (?:on )?${EN_WEEKDAY}\b`),
  ],
  rescheduled: [
    re(String.raw`\b(?:reagend[eé]|reprogram[eé]|mov[ií]|cambi[eé])\b[^.!\n]{0,40}\b${VISIT}\b`),
    re(String.raw`\b${VISIT}\b[^.!\n]{0,40}\b(?:qued[oó]|queda|est[aá]|ha quedado|ha sido|fue|se)\s+(?:reagendad|reprogramad|movid|cambiad)[ao]\b`),
    re(String.raw`\b${VISIT}\s+(?:reagendad|reprogramad|movid|cambiad)[ao]\b`),
    re(String.raw`\b${VISIT}\b[^.!\n]{0,25}\b(?:se\s+)?(?:reagend[oó]|reprogram[oó]|movi[oó]|cambi[oó])\b`),
    re(String.raw`\b(?:reagendad|reprogramad|movid|cambiad)[ao]\s+(?:la |tu |su |el )?${VISIT}\b`),
    re(String.raw`\bI${EN_HAVE}\s+(?:moved|rescheduled|changed)\b[^.!\n]{0,40}\b${EN_VISIT}\b`),
    re(String.raw`\byour\s+${EN_VISIT}\b[^.!\n]{0,40}?\b(?:is|has been|was)\s+(?:moved|rescheduled|changed)\b`),
  ],
  cancelled: [
    re(String.raw`\b(?:cancel[eé]|anul[eé])\b[^.!\n]{0,40}\b${VISIT}\b`),
    re(String.raw`\b${VISIT}\b[^.!\n]{0,40}\b(?:qued[oó]|queda|est[aá]|ha quedado|ha sido|fue|se)\s+(?:cancelad|anulad)[ao]\b`),
    re(String.raw`\b${VISIT}\s+(?:cancelad|anulad)[ao]\b`),
    re(String.raw`\b${VISIT}\b[^.!\n]{0,25}\b(?:se\s+)?(?:cancel[oó]|anul[oó])\b`),
    re(String.raw`\b(?:cancelad|anulad)[ao]\s+(?:la |tu |su |el )?${VISIT}\b`),
    re(String.raw`\bI${EN_HAVE}\s+cancell?ed\b[^.!\n]{0,40}\b${EN_VISIT}\b`),
    re(String.raw`\byour\s+${EN_VISIT}\b[^.!\n]{0,40}?\b(?:is|has been|was)\s+cancell?ed\b`),
  ],
  handed_off: [
    re(String.raw`\b${PERSON}\b[^.!\n]{0,40}\b(?:te|le|los|les|os)\s+(?:contactar[aá]n?|escribir[aá]n?|llamar[aá]n?|buscar[aá]n?|atender[aá]n?|va(?:n)? a (?:contactar|escribir|llamar|atender))\b`),
    re(String.raw`\bse pondr[aá]n? en contacto\b`),
    re(String.raw`\b(?:avis[eé]|notifiqu[eé]|escal[eé]|inform[eé]|pas[eé]|canalic[eé]|deriv[eé]|avisado|notificado|escalado|informado|canalizado|derivado)\b[^.!\n]{0,25}\b(?:a|al)\s+(?:(?:un|una|tu|su|nuestro|nuestra|el|la)\s+)?${PERSON}\b`),
    re(String.raw`\b(?:pas[eé]|transfer[ií]|compart[ií]|envi[eé]|turn[eé]|pasado|transferido|compartido|enviado|turnado)\b[^.!\n]{0,30}\b(?:datos|perfil|caso|informaci[oó]n|solicitud|registro)\b[^.!\n]{0,30}\b${PERSON}\b`),
    re(String.raw`\b(?:te|le|los|les)\s+contacta(?:n|r[aá]n?)?\s+(?:en breve|pronto|por (?:aqu[ií]|este))`),
    re(String.raw`\ben (?:breve|unos minutos|un momento)\b[^.!\n]{0,20}\b(?:te|le) (?:escribe|escribir[aá]|contacta|contactar[aá]|llama|llamar[aá])\b`),
    re(String.raw`\b(?:te|le) (?:paso|transfiero|comunico|conecto|canalizo|pongo en contacto) con\b[^.!\n]{0,20}\b(?:${PERSON}|persona)\b`),
    re(String.raw`\b${EN_PERSON}\s+(?:will|['’]ll)\s+(?:be in touch|follow up|contact|call|text|message|write|reach out|get in touch)\b`),
    re(String.raw`\bI${EN_HAVE}\s+(?:notified|informed|told)\s+(?:an?\s+)?(?:agent|advisor|colleague)\b`),
    re(String.raw`\bI${EN_HAVE}\s+let\s+(?:an?\s+|the\s+|our\s+)?(?:agent|advisor|colleague)\s+know\b`),
    re(String.raw`\bI${EN_HAVE}\s+(?:passed|shared|sent)\s+(?:your\s+)?(?:contact\s+)?(?:details|request|information)\s+(?:to|with)\s+(?:an?\s+|the\s+)?(?:agent|advisor|colleague)\b`),
    re(String.raw`\bI['’]?(?:m|\s+am)\s+(?:connecting|transferring)\s+you\s+(?:to|with)\s+(?:an?\s+|the\s+)?(?:agent|advisor|colleague)\b`),
  ],
  sent: [
    re(String.raw`\b(?:te|le|les|os)\s+(?:la |las |lo |los )?(?:envi[eé]|mand[eé]|compart[ií]|adjunt[eé])\b[^.!\n]{0,30}\b${FILES}\b`),
    re(String.raw`\b${FILES}\b[^.!\n]{0,20}\b(?:te|le|ya te|ya le) (?:las |los |la |lo )?(?:envi[eé]|mand[eé]|acabo de (?:enviar|mandar|compartir))\b`),
    re(String.raw`\b(?:acabo de|ya te|te acabo de)\s+(?:enviar|mandar|compartir|envi[eé]|mand[eé])\b`),
    re(String.raw`\baqu[ií] (?:te )?(?:van|tienes|est[aá]n) (?:las|los) (?:fotos|im[aá]genes|videos|planos)\b`),
    re(String.raw`\bI${EN_HAVE}\s+(?:sent|shared|attached)\b[^.!\n]{0,30}\b${EN_FILES}\b`),
    re(String.raw`\bhere are the (?:photos|pictures|images|videos|floor plans)\b`),
  ],
  opted_out: [
    re(String.raw`\b(?:te|le)\s+(?:di|he dado|hemos dado)\s+de baja\b`),
    re(String.raw`\b(?:qued[oó]|est[aá]s?|has quedado)\s+dad[oa] de baja\b`),
    re(String.raw`\bya no (?:te|le) (?:enviaremos|escribiremos|contactaremos|volveremos a (?:escribir|contactar))\b`),
    re(String.raw`\byou(?:['’]ve been| have been| are)\s+(?:unsubscribed|removed from our list)\b`),
    re(String.raw`\bwe\s+(?:won['’]t|will not)\s+(?:message|contact) you again\b`),
  ],
};

/** A handoff-shaped segment about confirming a fact or sharing an address is not a handoff claim. */
const FACT_PROMISE = re(String.raw`confirm|direcci[oó]n|ubicaci[oó]n|address|location`);
/** Conditions describe a future booking; they do not claim one. */
const CONDITION = re(String.raw`\b(?:una vez que|cuando|hasta que|en cuanto|si (?:ya )?(?:tienes|hay|quieres|prefieres)|si (?:quiere|gusta|desea|prefiere) que|once|when|if|as soon as|after you)\b`);
/** A negation governing the assertion kills it ("no tengo ninguna visita agendada", "tu visita no está agendada"); a stray "no" nearby ("no te preocupes, tu visita está agendada") does not. */
const NO = String.raw`\b(?:no|ni|nunca|jam[aá]s|sin)\b`;
const STEMS = String.raw`(?:agend|reserv|registr|confirm|apart|program)`;
/** Up to three determiners or new/other words ("una nueva", "otra", "tu") may stand between the negation and the visit; any other word or punctuation ends the gap. "no quedó" governs the booking too. */
const NEGATED = re(String.raw`${NO}\s*(?:(?:tengo|hay|queda|est[aá]|he|hice|ha|fue|pued[oe]|quier[oe]|deb[oe]|podemos|tenemos|se)\s*)?(?:ningun[oaú]?\s*)?(?:(?:\b(?:una|un|otra|otro|nueva|nuevo|la|el|tu|su)\s+){0,3}?${VISIT}\b[^.!?\n]{0,25}\b)?${STEMS}|${NO}\s+(?:(?:ha|han)\s+)?qued[oó]\b[^,;:.!?\n]{0,25}?\b${STEMS}`);
const CHANGE_STEMS = String.raw`(?:reagend|reprogram|mov|cambi|cancel|anul)`;
const CHANGE_NEGATED = re(String.raw`${NO}\s*(?:(?:ha sido|tengo|hay|queda|est[aá]|he|hice|ha|fue|pued[oe]|quier[oe]|deb[oe]|podemos|tenemos|se)\s*)?(?:ningun[oaú]?\s*)?(?:(?:la|lo|las|los|le|les|me|te|nos)\s+)?(?:${VISIT}\b[^.!?\n]{0,25}\b)?${CHANGE_STEMS}`);
/** English negations: "not booked", "haven't scheduled", "no visit booked", "can't move". */
/** "let me know if" asks the lead back; its "if" is not a condition on the claim. */
const ASK_BACK = re(String.raw`\b(?:let|tell|message|write|text|call|ping)\s+me(?:\s+know)?\s+(?:if|when)\b`);
const ASK_BACK_G = new RegExp(ASK_BACK.source, 'giu');
/** "to get your visit booked" and "para dejar tu visita agendada" give a purpose; no booking is claimed. */
const PURPOSE = re(String.raw`\b(?:to (?:get|have|make|keep|leave|put|set) (?:your|the) (?:visit|viewing|appointment|showing)|para (?:dejar|tener|hacer|mantener|poner|quedar) (?:tu|su) (?:visita|cita|recorrido|llamada))\b`);
/** An offer ("if you want, an agent will call you") is not a handoff claim. */
const OFFER = re(String.raw`\b(?:if you (?:want|like|prefer|wish)|si (?:lo )?(?:quieres|prefieres|deseas|gustas|quiere|prefiere|desea|gusta))\b`);
const EN_NO = String.raw`(?:\bnot\b|n['’]t\b|\bno\b|\bnever\b|\bnothing\b|\bcannot\b|\bwithout\b)`;
// "Don't forget your visit booked" and "don't worry, it's booked" are reminders, not negations: the gap may not hold forget, worry or miss.
const EN_NEGATED = re(String.raw`${EN_NO}\s*(?:(?!forget|worry|miss)[\p{L}']+\s+){0,3}?(?:book|schedul|reserv|confirm|arrang|set)`);
const EN_CHANGE_NEGATED = re(String.raw`${EN_NO}\s*(?:[\p{L}']+\s+){0,3}?(?:mov|reschedul|chang|cancel)`);
const URL = /https?:\/\/\S+/i;

/** Sentences, with every question split off on its own: "¿...?" offers an action, never claims it. */
function segments(text: string): string[] {
  return text
    .split(/(?<=[.!?\n;])\s+|(?=¿)/u)
    .map((segment) => segment.replace(/(?:[,;:]|\s)+[^,;:?!]*\?\s*$/u, ''))
    .filter((segment) => !/^¿|\?\s*$/u.test(segment.trim()));
}

/** Every action the text claims, once each, in a stable order. */
export function claimedActions(text: string): ClaimedAction[] {
  const found = new Set<ClaimedAction>();
  for (const segment of segments(text)) {
    for (const action of Object.keys(PATTERNS) as ClaimedAction[]) {
      if (action === 'handed_off' && (FACT_PROMISE.test(segment) || OFFER.test(segment))) continue;
      const conditional = CONDITION.test(segment.replace(ASK_BACK_G, ' '));
      if (action === 'booked' && (conditional || PURPOSE.test(segment) || NEGATED.test(segment) || EN_NEGATED.test(segment))) continue;
      if (
        (action === 'rescheduled' || action === 'cancelled')
        && (conditional || CHANGE_NEGATED.test(segment) || EN_CHANGE_NEGATED.test(segment))
      ) continue;
      if (PATTERNS[action].some((pattern) => pattern.test(segment))) found.add(action);
    }
  }
  return (['booked', 'rescheduled', 'cancelled', 'handed_off', 'sent', 'opted_out'] as const).filter((action) => found.has(action));
}

/** Claimed actions the run did not perform. A successful send_email or a link in the text backs a "sent" claim; a booking hands off. */
export function unbackedClaims(text: string, done: RunActions): ClaimedAction[] {
  return claimedActions(text).filter((action) => {
    if (action === 'booked') return !done.booked && !done.rescheduled;
    if (action === 'rescheduled') return !done.rescheduled;
    if (action === 'cancelled') return !done.cancelled;
    if (action === 'handed_off') return !done.handedOff && !done.booked;
    if (action === 'opted_out') return !done.optedOut;
    return !done.sent && !URL.test(text);
  });
}
