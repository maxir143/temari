import { describe, expect, it } from 'vitest';
import { leadLanguage } from './language.ts';

describe('leadLanguage', () => {
  it.each([
    ['Spanish', ['Hola, busco un departamento en Polanco'], 'es'],
    ['English', ['Hello, I am looking for an apartment in Polanco'], 'en'],
    ['shared words only', ['He estado pensando'], 'es'],
    ['shared word has', ['Has llamado'], 'es'],
    ['shared word sale', ['Sale caro'], 'es'],
    ['me and roof garden', ['Me gusta el roof garden del penthouse'], 'es'],
    ['English request', ['Hi, I want to see the apartment'], 'en'],
    ['English question', ['Is it available this week?'], 'en'],
    ['English like', ['I like the place in Roma Norte'], 'en'],
    ['English history then yes', ['Hi, I want to see the apartment', 'Yes'], 'en'],
    ['Spanish history then thanks', ['Hola, busco un departamento', 'Thanks'], 'es'],
    ['mixed tie', ['Hola, hello'], 'es'],
    ['only will', ['Will'], 'es'],
    ['only bare domain', ['example.com/rent'], 'es'],
    ['only hello', ['Hello'], 'es'],
    ['very short Spanish', ['Sí'], 'es'],
    ['very short English', ['Hi'], 'es'],
    ['number only', ['+52 55 1234 5678'], 'es'],
    ['name only', ['Ana'], 'es'],
    ['link only', ['https://example.com/house'], 'es'],
    ['no text', [], 'es'],
    ['switch to English', ['Hola, busco un departamento', 'Hello, I would like to see the apartment'], 'en'],
    ['switch to Spanish', ['Hello, I need info', 'Hola, busco un departamento'], 'es'],
    ['switches back to Spanish', ['I want to see the apartment', 'Prefiero hablar en español por favor'], 'es'],
    ['switches back to English', ['Quiero ver el depa', 'I prefer to speak English'], 'en'],
    ['Spanish does not speak English', ['No hablo inglés'], 'es'],
    ['English does not speak Spanish', ['I do not speak Spanish'], 'en'],
  ])('%s', (_label, texts, expected) => {
    expect(leadLanguage(texts)).toBe(expected);
  });
});
