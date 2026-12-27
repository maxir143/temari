import { describe, expect, it } from 'vitest';
import { missingFact } from './missing-fact.ts';

const LEAD = 'Quiero saber la dirección exacta del desarrollo';

describe('missingFact', () => {
  describe('statements that a person will confirm a fact', () => {
    it('returns the sentence without the person clause (Spanish, after a semicolon)', () => {
      expect(missingFact('No tengo la dirección exacta; un agente podrá confirmarla.', LEAD))
        .toBe('No tengo la dirección exacta');
    });

    it('cuts the person clause at the connector before it and keeps the clause before "pero" (Spanish)', () => {
      expect(missingFact('Tengo la fecha de entrega parcial, pero nuestro equipo de ventas te confirmará la fecha exacta.', LEAD))
        .toBe('Tengo la fecha de entrega parcial');
    });

    it('accepts the verb before the person (Spanish)', () => {
      expect(missingFact('Tengo el precio parcial, lo explicará un asesor.', LEAD)).toBe('Tengo el precio parcial');
    });

    it('accepts persona, informar and revisar (Spanish)', () => {
      expect(missingFact('Tengo el plano parcial, una persona lo revisará.', LEAD)).toBe('Tengo el plano parcial');
      expect(missingFact('Tengo los datos del edificio, y nuestro equipo te informará el resto.', LEAD))
        .toBe('Tengo los datos del edificio');
    });

    it('accepts present and gerund forms and comprobar (Spanish)', () => {
      expect(missingFact('Tengo el precio parcial, un agente lo confirma.', LEAD)).toBe('Tengo el precio parcial');
      expect(missingFact('Tengo el precio parcial, pero un agente lo está confirmando con el dueño.', LEAD))
        .toBe('Tengo el precio parcial');
      expect(missingFact('Tengo el plazo parcial, pero nuestro equipo te aclara el resto.', LEAD)).toBe('Tengo el plazo parcial');
      expect(missingFact('Tengo el plano parcial, pero una persona lo comprueba.', LEAD)).toBe('Tengo el plano parcial');
    });

    it('accepts the English person words and verbs', () => {
      expect(missingFact('The exact address is not listed, but a colleague can check it.', LEAD))
        .toBe('The exact address is not listed');
      expect(missingFact('The deposit is pending, and someone will explain it later.', LEAD))
        .toBe('The deposit is pending');
      expect(missingFact('We have the floor plan, but a colleague will get back with the rest.', LEAD))
        .toBe('We have the floor plan');
      expect(missingFact('The price is partial, but an agent confirms it.', LEAD)).toBe('The price is partial');
    });

    it('reads curly apostrophes as straight ones (English)', () => {
      expect(missingFact('I don’t have the exact floor; an agent will confirm it.', LEAD))
        .toBe('I don’t have the exact floor');
    });

    it('does not split on an abbreviation, an ordinal or a price with dots', () => {
      expect(missingFact('Vivo en Av. Paseo 100, pero un agente podrá confirmar el número interior.', LEAD))
        .toBe('Vivo en Av. Paseo 100');
      expect(missingFact('Tengo el 4.º C disponible, pero un agente podrá confirmar el piso.', LEAD))
        .toBe('Tengo el 4.º C disponible');
      expect(missingFact('El precio publicado es $1.295.000, pero un agente podrá confirmar el descuento.', LEAD))
        .toBe('El precio publicado es $1.295.000');
    });

    it('keeps the commas and the address of the clause before the person, abbreviations included (Spanish)', () => {
      expect(missingFact('Las fichas de Calle Uno 2, Esc. 4, 3.º B no indican la superficie, un agente puede confirmarla.', LEAD))
        .toBe('Las fichas de Calle Uno 2, Esc. 4, 3.º B no indican la superficie');
      expect(missingFact('Las fichas de Calle Uno 2, Esc. 4, 3.º B no indican la superficie; un agente puede confirmarla', LEAD))
        .toBe('Las fichas de Calle Uno 2, Esc. 4, 3.º B no indican la superficie');
    });

    it('keeps a clause with a negation even when it has a verb of confirming (Spanish and English)', () => {
      expect(missingFact('Las fichas no confirman si tienen terraza, y un agente puede verificarlo.', LEAD))
        .toBe('Las fichas no confirman si tienen terraza');
      expect(missingFact('The floors don’t confirm whether there is a terrace, but an agent can verify it.', LEAD))
        .toBe('The floors don’t confirm whether there is a terrace');
    });

    it('cuts only the person clause and keeps the text after it (English)', () => {
      expect(missingFact('The deposit is pending, an agent will verify it and the schedule is fixed.', LEAD))
        .toBe('The deposit is pending, the schedule is fixed');
    });

    it('drops a contact clause and a fact that follows it (Spanish and English)', () => {
      expect(missingFact('Tengo el plano parcial, pero un agente te contactará para confirmarte el precio.', LEAD))
        .toBe('Tengo el plano parcial');
      expect(missingFact('The floor plan is partial, but an agent will get back to you with the exact price.', LEAD))
        .toBe('The floor plan is partial');
    });
  });

  describe('person forms', () => {
    it('accepts an indefinite or possessive Spanish form (algún, nuestro, mi)', () => {
      expect(missingFact('Algún asesor puede confirmar el depósito.', LEAD)).toBe('Algún asesor puede confirmar el depósito');
      expect(missingFact('Nuestro asesor puede confirmar el depósito.', LEAD)).toBe('Nuestro asesor puede confirmar el depósito');
      expect(missingFact('Mi compañera puede confirmar el depósito.', LEAD)).toBe('Mi compañera puede confirmar el depósito');
    });

    it('accepts an indefinite or possessive English form (one of our, our, another, someone)', () => {
      expect(missingFact('One of our agents can confirm the deposit.', LEAD)).toBe('One of our agents can confirm the deposit');
      expect(missingFact('Our advisor can confirm the deposit.', LEAD)).toBe('Our advisor can confirm the deposit');
      expect(missingFact('Another agent will confirm the floor.', LEAD)).toBe('Another agent will confirm the floor');
      expect(missingFact('Someone can confirm the deposit.', LEAD)).toBe('Someone can confirm the deposit');
    });

    it('does not take a definite person (Spanish and English)', () => {
      expect(missingFact('El equipo revisa los precios cada mes.', LEAD)).toBeNull();
      expect(missingFact('The team will check the price.', LEAD)).toBeNull();
    });

    it('does not take a person followed by a relative clause (Spanish and English)', () => {
      expect(missingFact('Somos un equipo que te informa de todo.', LEAD)).toBeNull();
      expect(missingFact('We are a team that will check everything for you.', LEAD)).toBeNull();
    });
  });

  describe('fallbacks when nothing meaningful is left', () => {
    it('uses the previous sentence when it has a negation (Spanish)', () => {
      expect(missingFact('La escritura no consta en el expediente. Un agente podrá confirmarla.', LEAD))
        .toBe('La escritura no consta en el expediente');
    });

    it('uses the previous sentence when it has a negation (English)', () => {
      expect(missingFact("The garage size isn't listed. A team member will check it.", LEAD))
        .toBe("The garage size isn't listed");
      expect(missingFact('We have no floor plan. An agent will verify it.', LEAD)).toBe('We have no floor plan');
    });

    it('uses the previous sentence by its negation, not a phrase list (Spanish)', () => {
      expect(missingFact('Las fichas no confirman si tienen terraza; un agente puede verificarlo', LEAD))
        .toBe('Las fichas no confirman si tienen terraza');
    });

    it('does not count "sin embargo" or "no obstante" as a negation (Spanish)', () => {
      expect(missingFact('La fecha es firme. Sin embargo, un agente podrá confirmarla.', LEAD)).toBe(LEAD);
      expect(missingFact('La fecha es firme. No obstante, un agente podrá confirmarla.', LEAD)).toBe(LEAD);
    });

    it('does not use a previous question, even with a negation', () => {
      expect(missingFact('¿No tengo la dirección exacta? Un agente podrá confirmarla.', LEAD)).toBe(LEAD);
    });

    it('uses the person sentence whole when a fact follows its verb (Spanish and English)', () => {
      expect(missingFact('Un agente puede confirmar si la terraza es compartida.', LEAD))
        .toBe('Un agente puede confirmar si la terraza es compartida');
      expect(missingFact('An agent can confirm whether the terrace is shared.', LEAD))
        .toBe('An agent can confirm whether the terrace is shared');
      expect(missingFact('Un agente te llamará para confirmar el horario.', LEAD))
        .toBe('Un agente te llamará para confirmar el horario');
      expect(missingFact('An agent will call you to confirm the schedule.', LEAD))
        .toBe('An agent will call you to confirm the schedule');
    });

    it('uses the lead text when no negation or fact follows (Spanish and English)', () => {
      expect(missingFact('Un agente podrá confirmarla.', LEAD)).toBe(LEAD);
      expect(missingFact('An agent will confirm it.', 'What is the exact address of the listing?'))
        .toBe('What is the exact address of the listing?');
    });

    it('uses the person sentence when the lead text is only a media note (Spanish and English)', () => {
      expect(missingFact('Un agente podrá confirmarla.', '[Imagen]')).toBe('Un agente podrá confirmarla');
      expect(missingFact('An agent will confirm it.', '[Image]')).toBe('An agent will confirm it');
    });

    it('joins several statements with ". " and does not repeat a lead fallback', () => {
      expect(missingFact(
        'No tengo el número de recámaras; un agente podrá confirmarlo. Tampoco tengo el costo de mantenimiento, y nuestro equipo te lo explicará.',
        LEAD,
      )).toBe('No tengo el número de recámaras. Tampoco tengo el costo de mantenimiento');
      expect(missingFact('Un agente podrá confirmarlo. Un agente podrá confirmarla.', LEAD)).toBe(LEAD);
    });

    it('adds no second mark after a statement that ends with "?"', () => {
      expect(missingFact('Un agente podrá confirmarlo. Tengo el plano parcial, pero una persona lo revisará.', '¿Cuál es la dirección exacta?'))
        .toBe('¿Cuál es la dirección exacta? Tengo el plano parcial');
    });

    it('cuts to 500 characters at a word end', () => {
      const result = missingFact(`Tengo ${Array(200).fill('dato').join(' ')}, pero un agente podrá confirmarlo.`, LEAD);
      expect(result!.length).toBeLessThanOrEqual(500);
      expect(result!.split(' ').every((word) => word === 'dato' || word === 'Tengo')).toBe(true);
    });
  });

  describe('questions and offers that ask a person to act', () => {
    it('takes the negative statement before "¿" in the same sentence (Spanish and English)', () => {
      expect(missingFact('No tengo el precio exacto; ¿quieres que un agente lo consulte?', LEAD)).toBe('No tengo el precio exacto');
      expect(missingFact('We don’t have the exact price; would you like an agent to request it?', LEAD))
        .toBe('We don’t have the exact price');
    });

    it('takes the negative statement before a missing "¿" (Spanish)', () => {
      expect(missingFact('No tengo el precio exacto, quieres que un agente lo consulte?', LEAD)).toBe('No tengo el precio exacto');
    });

    it('takes the previous statement when the question has no negation of its own (Spanish and English)', () => {
      expect(missingFact('No tengo el precio exacto. ¿Quieres que un agente lo consulte?', LEAD)).toBe('No tengo el precio exacto');
      expect(missingFact('We don’t have the exact price. Would you like an agent to request it?', LEAD))
        .toBe('We don’t have the exact price');
    });

    it('takes the statement before the last comma of an English question', () => {
      expect(missingFact('We don’t have the exact price, would you like me to ask an agent?', LEAD))
        .toBe('We don’t have the exact price');
    });

    it('ignores an offer with no negative statement before it (Spanish and English)', () => {
      expect(missingFact('Puedo pedir a un agente que confirme el precio.', LEAD)).toBeNull();
      expect(missingFact('I can ask an agent to check the price.', LEAD)).toBeNull();
    });

    it('ignores a question with no person (Spanish and English)', () => {
      expect(missingFact('No tengo el precio exacto, ¿quieres que lo consulte?', LEAD)).toBeNull();
      expect(missingFact('We don’t have the exact price; would you like me to request it?', LEAD)).toBeNull();
    });

    it('ignores a refusal with fewer than 2 meaningful words before the question (Spanish and English)', () => {
      expect(missingFact('No, gracias. ¿Quieres que un agente lo consulte?', LEAD)).toBeNull();
      expect(missingFact('No, thanks. Would you like an agent to request it?', LEAD)).toBeNull();
    });

    it('takes a request whose person is followed by "que" or "that" (Spanish and English)', () => {
      expect(missingFact('No tengo el plano; ¿quieres que le pida a un agente que revise si hay más?', LEAD))
        .toBe('No tengo el plano');
      expect(missingFact('We don’t have the floor plan; would you like me to ask an agent that checks for more?', LEAD))
        .toBe('We don’t have the floor plan');
    });

    it('takes a Spanish subjunctive ask: confirme, verifique, revise, aclare, informe, explique, compruebe, facilite', () => {
      expect(missingFact('No tengo el precio exacto, ¿quieres que un agente lo confirme?', LEAD)).toBe('No tengo el precio exacto');
      expect(missingFact('No tengo el precio exacto, ¿quieres que un agente lo verifique?', LEAD)).toBe('No tengo el precio exacto');
      expect(missingFact('No tengo el plano, ¿quieres que un asesor lo revise?', LEAD)).toBe('No tengo el plano');
      expect(missingFact('No tengo el plazo, ¿quieres que un asesor lo aclare?', LEAD)).toBe('No tengo el plazo');
      expect(missingFact('No tengo la fecha, ¿quieres que una persona la informe?', LEAD)).toBe('No tengo la fecha');
      expect(missingFact('No tengo el uso permitido, ¿quieres que un agente lo explique?', LEAD)).toBe('No tengo el uso permitido');
      expect(missingFact('No tengo el dato, ¿quieres que un agente lo compruebe?', LEAD)).toBe('No tengo el dato');
      expect(missingFact('No tengo el dato, ¿quieres que un agente lo facilite?', LEAD)).toBe('No tengo el dato');
    });

    it('takes a Spanish request to get a fact through "ayude a obtener" or "ayude a conseguir"', () => {
      expect(missingFact('No tengo el plano; ¿quieres que un agente me ayude a conseguirlo?', LEAD)).toBe('No tengo el plano');
      expect(missingFact('No tengo el plano; ¿quieres que un agente me ayude a obtenerlo?', LEAD)).toBe('No tengo el plano');
    });

    it('cuts without a "¿" at the first boundary after the negation (Spanish and English)', () => {
      expect(missingFact('No tengo el precio, si quieres, puedo pedir a un agente que lo confirme.', LEAD))
        .toBe('No tengo el precio');
      expect(missingFact('We don’t have the price, if you want, I can ask an agent to check it.', LEAD))
        .toBe('We don’t have the price');
    });

    it('falls through to the previous statement when the prefix has fewer than 2 meaningful words (Spanish and English)', () => {
      expect(missingFact('No tengo el precio exacto. No, gracias, quieres que un agente lo consulte?', LEAD))
        .toBe('No tengo el precio exacto');
      expect(missingFact('We don’t have the exact price. No, thanks, would you like an agent to request it?', LEAD))
        .toBe('We don’t have the exact price');
    });

    it('keeps today\'s statement and does not add the question one (Spanish and English)', () => {
      expect(missingFact('No tengo la fecha de entrega; un agente podrá confirmarla. ¿Quieres que un agente lo consulte?', LEAD))
        .toBe('No tengo la fecha de entrega');
      expect(missingFact('We don’t have the delivery date; an agent will confirm it. Would you like an agent to request it?', LEAD))
        .toBe('We don’t have the delivery date');
    });
  });

  describe('not a missing fact', () => {
    it('ignores a question (Spanish and English)', () => {
      expect(missingFact('¿Quieres que un agente confirme la dirección?', LEAD)).toBeNull();
      expect(missingFact('Would you like an agent to verify the floor?', LEAD)).toBeNull();
    });

    it('ignores an offer (Spanish and English)', () => {
      expect(missingFact('Si quieres, puedo pedir a un agente que confirme el precio.', LEAD)).toBeNull();
      expect(missingFact('If you want, I can ask an agent to check the deposit.', LEAD)).toBeNull();
    });

    it('ignores the fixed handoff line', () => {
      expect(missingFact('Un agente te escribirá por aquí.', LEAD)).toBeNull();
    });

    it('ignores an agent who only contacts the lead, with no fact after the verb (Spanish and English)', () => {
      expect(missingFact('Un agente te contactará en breve.', LEAD)).toBeNull();
      expect(missingFact('An agent will get back to you.', LEAD)).toBeNull();
    });

    it('ignores a confirmed visit (Spanish and English)', () => {
      expect(missingFact('Un agente te confirmará la visita.', LEAD)).toBeNull();
      expect(missingFact('An agent will confirm your visit for Friday.', LEAD)).toBeNull();
    });

    it('returns null when the reply has no person statement', () => {
      expect(missingFact('Tengo la dirección exacta.', LEAD)).toBeNull();
    });

    it('returns null when there is nothing to fall back on', () => {
      expect(missingFact('Un agente podrá confirmarla.', '')).toBeNull();
      expect(missingFact('Un agente podrá confirmarla.', '   ')).toBeNull();
    });
  });
});
