import type { MediaLink } from '@temari/contracts';
import { leadWords } from './lead-media.ts';

export type LeadLanguage = 'es' | 'en';

const SPANISH = new Set([
  'al', 'algo', 'algun', 'alguna', 'algunas', 'algunos',
  'antes', 'ahi', 'ahora', 'aqui', 'asi', 'aun',
  'bien', 'buenas', 'buenos', 'busca', 'buscar', 'busco',
  'cada', 'casi', 'cita', 'como', 'comprar', 'cual',
  'cuando', 'cuanto', 'cuanta', 'cuantos', 'cuantas', 'de',
  'del', 'depa', 'departamento', 'desde', 'dia', 'dias',
  'disponible', 'disponibles', 'donde', 'dos', 'ella', 'ellas',
  'ellos', 'en', 'entiendo', 'entre', 'eres', 'es', 'esa', 'esas',
  'espanol', 'ese', 'esos', 'esta', 'estas', 'este', 'esto',
  'estos', 'estoy', 'gracias', 'gusta', 'gustaria', 'habla',
  'hablar', 'hablas', 'hablo', 'hace', 'hola', 'horario',
  'horarios', 'hoy', 'informacion', 'ingles', 'interesa', 'las',
  'le', 'les', 'los', 'manana', 'mas', 'mes',
  'mis', 'mucha', 'muchas', 'mucho', 'muchos', 'muy',
  'necesito', 'necesitamos', 'noches', 'nos', 'nuestra', 'nuestro',
  'os', 'para', 'pero', 'poco', 'podemos',
  'por', 'porque', 'precio', 'prefiere', 'prefiero', 'proxima',
  'proximo', 'puede', 'pueden', 'puedes', 'puedo', 'podria',
  'podrias',
  'que', 'quien', 'quienes', 'quiero', 'quiere', 'quieres',
  'renta', 'rentar', 'se', 'semana', 'sobre', 'su',
  'sus', 'tal', 'tambien', 'tarde', 'tardes', 'tiene',
  'tienen', 'tengo', 'tu', 'tus', 'un', 'una',
  'unas', 'unos', 'usted', 'ustedes', 'vender', 'ver',
  'visita', 'visitar', 'ya',
]);

const ENGLISH = new Set([
  'about', 'after', 'again', 'all', 'also', 'am',
  'an', 'and', 'any', 'apartment', 'appointment', 'at',
  'available', 'availability', 'because', 'been', 'before', 'but',
  'buy', 'by', 'cant', 'could', 'day', 'days',
  'did', 'didnt', 'does', 'doesnt', 'dont', 'english',
  'for', 'from', 'get', 'good', 'had', 'have',
  'hello',
  'her', 'here', 'hey', 'hi', 'him', 'his',
  'home', 'house', 'how', 'i', 'im', 'in',
  'information', 'interested', 'into', 'is', 'isnt', 'it',
  'its', 'just', 'know', 'like', 'looking', 'many',
  'month', 'more', 'morning', 'much', 'my', 'need',
  'needs', 'not', 'now', 'of', 'on', 'one',
  'or', 'our', 'please', 'prefer', 'price', 'property',
  'rent', 'right', 'see', 'she', 'should', 'show',
  'some', 'soon', 'sorry', 'spanish', 'speak', 'talk',
  'tell',
  'thank', 'thanks', 'that', 'the', 'their', 'them',
  'then', 'there', 'these', 'they', 'thing', 'think',
  'this', 'those', 'to', 'today', 'tomorrow', 'too',
  'understand', 'up', 'us', 'visit',
  'want', 'wanted', 'was', 'we', 'week', 'well',
  'were', 'what', 'whats', 'when', 'where', 'which',
  'who', 'why', 'with', 'would', 'yes', 'you',
  'your', 'youre',
]);

function fold(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function words(text: string): string[] {
  const withoutLinks = text
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ')
    .replace(/\b\S+@\S+\b/g, ' ')
    .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:\/\S*)?/gi, ' ');
  return fold(withoutLinks)
    .replace(/['’]/g, '')
    .split(/[^a-z]+/)
    .filter((word) => word !== '');
}

function score(text: string): { es: number; en: number } {
  let es = 0;
  let en = 0;
  for (const word of words(text)) {
    if (SPANISH.has(word)) es += 1;
    if (ENGLISH.has(word)) en += 1;
  }
  return { es, en };
}

/** The language the lead's own words show, or null when no text decides it. */
function languageOfWords(inboundTexts: readonly string[]): LeadLanguage | null {
  for (let index = inboundTexts.length - 1; index >= 0; index -= 1) {
    const { es, en } = score(inboundTexts[index]!);
    if (es === en) continue;
    if (Math.max(es, en) < 2) continue;
    return en > es ? 'en' : 'es';
  }
  return null;
}

/**
 * The lead's language from their inbound texts, oldest first. Words shared by
 * both languages count for neither. The newest text where one language leads
 * with at least two words decides; a tie, fewer words, no text, or only
 * numbers, names or links is skipped, and no deciding text is Spanish.
 */
export function leadLanguage(inboundTexts: readonly string[]): LeadLanguage {
  return languageOfWords(inboundTexts) ?? 'es';
}

/**
 * The language every lead-facing text of a run is written in: the lead's own
 * words, then the lead's stored language, then the agent setting, then Spanish.
 */
export function leadLanguageOf(
  messages: readonly { direction: string; body: string; logged?: boolean; attachments?: readonly MediaLink[] }[],
  storedLanguage: LeadLanguage | null | undefined,
  agentLanguage: LeadLanguage | null | undefined,
): LeadLanguage {
  return languageOfWords(
    messages
      .filter((message) => message.direction === 'inbound' && message.logged !== true)
      .map((message) => leadWords(message)),
  ) ?? storedLanguage ?? agentLanguage ?? 'es';
}
