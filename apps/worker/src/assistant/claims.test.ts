import { describe, expect, it } from 'vitest';
import { claimedActions, unbackedClaims } from './claims.ts';

const NOTHING = { booked: false, handedOff: false, optedOut: false, sent: false };

describe('unbacked claims (docs/domains/assistant.md)', () => {
  it('a booking stated without book_appointment is unbacked; with it, backed', () => {
    for (const text of [
      'Listo, agendé tu visita para el jueves a las 10:00.',
      'Tu cita quedó confirmada para mañana.',
      'Cita registrada para el martes 15 de septiembre a las 10:30 am.',
      '¡Perfecto! Nos vemos el viernes.',
    ]) {
      expect(unbackedClaims(text, NOTHING)).toEqual(['booked']);
      expect(unbackedClaims(text, { ...NOTHING, booked: true })).toEqual([]);
    }
  });

  it('a handoff stated without handoff is unbacked; a handoff or a booking backs it', () => {
    for (const text of [
      'Ya avisé a un asesor, te contacta en breve por aquí.',
      'Un asesor se pondrá en contacto contigo.',
      'He compartido tu perfil con el asesor encargado.',
      'Te paso con un agente.',
    ]) {
      expect(unbackedClaims(text, NOTHING)).toEqual(['handed_off']);
      expect(unbackedClaims(text, { ...NOTHING, handedOff: true })).toEqual([]);
      expect(unbackedClaims(text, { ...NOTHING, booked: true })).toEqual([]);
    }
  });

  it('a send stated without a link in the reply is unbacked, accented forms included', () => {
    for (const text of ['Te mandé las fotos a este chat.', 'Te acabo de enviar el brochure.', 'Las fotos ya te las envié.']) {
      expect(unbackedClaims(text, NOTHING)).toEqual(['sent']);
    }
    expect(unbackedClaims('Aquí te comparto el enlace: https://example.test/ficha', NOTHING)).toEqual([]);
  });

  it('a successful send_email backs a sent claim', () => {
    expect(unbackedClaims('Listo, ya te envié la ficha a tu correo.', { ...NOTHING, sent: true })).toEqual([]);
    expect(unbackedClaims('Listo, ya te envié la ficha a tu correo.', NOTHING)).toEqual(['sent']);
  });

  it('an opt-out stated without opt_out is unbacked', () => {
    expect(unbackedClaims('Listo, te di de baja de nuestra lista.', NOTHING)).toEqual(['opted_out']);
    expect(unbackedClaims('Listo, te di de baja de nuestra lista.', { ...NOTHING, optedOut: true })).toEqual([]);
  });

  it('"an agent will confirm" a missing fact or an address is not a handoff claim', () => {
    expect(claimedActions('No tengo ese dato; un agente te lo confirmará.')).toEqual([]);
    expect(claimedActions('Un agente te escribirá con la dirección exacta.')).toEqual([]);
  });

  it('questions and conditions offer or describe an action, they do not claim it', () => {
    expect(claimedActions('¿Quieres que te mande fotos?')).toEqual([]);
    expect(claimedActions('¿Te agendo una visita o prefieres que te contacte un asesor?')).toEqual([]);
    expect(claimedActions('Comparto la dirección una vez que tengamos una visita agendada.')).toEqual([]);
    // A question after a claim does not hide the claim.
    expect(claimedActions('Te acabo de mandar las fotos 📸 ¿Agendamos?')).toEqual(['sent']);
  });

  it('negated bookings and shared facts are handled by their patterns', () => {
    expect(claimedActions('No tengo ninguna visita agendada; ¿qué día prefieres?')).toEqual([]);
    expect(claimedActions('Tu visita no está agendada todavía.')).toEqual([]);
    expect(claimedActions('Tu visita está agendada para el jueves.')).toEqual(['booked']);
    expect(claimedActions('No te preocupes, tu visita está agendada para el jueves.')).toEqual(['booked']);
    expect(claimedActions('He compartido tus datos con un asesor.')).toEqual(['handed_off']);
  });

  it('a negation with up to three words before the visit, or on quedó, claims no booking', () => {
    for (const text of [
      'Aún no hay una nueva visita agendada.',
      'La visita no quedó agendada.',
      'No quedó una nueva visita agendada.',
      "There isn't a new visit booked yet.",
    ]) {
      expect(claimedActions(text)).toEqual([]);
    }
  });

  it('a negation cut off by a comma does not hide a booking after it', () => {
    expect(claimedActions('No te preocupes, tu visita está agendada.')).toEqual(['booked']);
    expect(claimedActions('No hay problema, tu visita quedó agendada.')).toEqual(['booked']);
    expect(claimedActions("Don't worry, your visit is booked.")).toEqual(['booked']);
  });

  it('a booking under a "no" that is not a negation of the visit still claims it', () => {
    for (const text of [
      'No olvides que tu visita está agendada.',
      'No olvides tu visita agendada para el lunes.',
      'No solo tu visita quedó agendada.',
      'No faltes a tu visita agendada',
      'Sin problema tu visita quedó agendada para el lunes',
      'No dudes que tu visita está confirmada',
      'No te preocupes tu visita está agendada',
    ]) {
      expect(claimedActions(text)).toEqual(['booked']);
    }
  });

  it('a trailing question does not hide the claim before it', () => {
    expect(claimedActions('Listo, agendé tu visita para el jueves, necesitas algo más?')).toEqual(['booked']);
    expect(claimedActions('Te mandé las fotos, las recibiste?')).toEqual(['sent']);
  });

  it('a complaint answer that apologises and applies a note claims no handoff', () => {
    const text = 'Lamento mucho el retraso en la entrega de tu departamento. Escríbeme por este medio con tu número de contrato; revisamos el avance de obra con la desarrolladora y te respondemos en un máximo de 48 horas con una fecha actualizada o las opciones de compensación que marque tu contrato.';
    expect(claimedActions(text)).toEqual([]);
    expect(unbackedClaims(text, NOTHING)).toEqual([]);
  });

  it('reschedule claims need the reschedule tool and do not trip the booked claim', () => {
    for (const text of [
      'Ya moví tu visita al jueves a las 10:00.',
      'Listo, reagendé tu cita para el viernes.',
      'Tu visita quedó reagendada para el lunes.',
      'Visita reagendada: jueves 17:00.',
    ]) {
      expect(unbackedClaims(text, NOTHING)).toEqual(['rescheduled']);
      expect(unbackedClaims(text, { ...NOTHING, rescheduled: true })).toEqual([]);
    }
    expect(unbackedClaims('Tu visita quedó agendada para el jueves.', { ...NOTHING, rescheduled: true }))
      .toEqual([]);
  });

  it('cancel claims need the cancel tool', () => {
    for (const text of [
      'Ya cancelé tu visita del jueves.',
      'Tu cita quedó cancelada.',
      'Visita cancelada: jueves 17:00.',
    ]) {
      expect(unbackedClaims(text, NOTHING)).toEqual(['cancelled']);
      expect(unbackedClaims(text, { ...NOTHING, cancelled: true })).toEqual([]);
    }
  });

  it('negations and questions about moving or cancelling claim nothing', () => {
    for (const text of [
      'No moví tu visita; sigue el jueves.',
      'Tu visita no está reagendada.',
      'No cancelé tu visita.',
      'Tu cita no está cancelada.',
      '¿Quieres que reagende tu visita?',
      '¿Cancelo tu visita del jueves?',
      'Si quieres cambiar tu visita, dime.',
    ]) {
      expect(claimedActions(text)).toEqual([]);
    }
    expect(claimedActions('No te preocupes, tu visita está reagendada.')).toEqual(['rescheduled']);
  });

  it('pronoun negations and conditional offers claim no reschedule or cancel', () => {
    for (const text of [
      'No la moví, tu visita sigue el jueves.',
      'No lo cancelé, tu cita sigue en pie.',
      'Si quiere que cambie su visita, dígame.',
      'Si quiere que reagende su visita, dígame.',
      'Si gusta que cancele su cita, avíseme.',
    ]) {
      expect(claimedActions(text)).toEqual([]);
    }
    expect(claimedActions('Listo, ya moví tu visita al viernes.')).toEqual(['rescheduled']);
    expect(claimedActions('No te preocupes, ya cancelé tu visita.')).toEqual(['cancelled']);
    expect(claimedActions('Si tienes dudas, dime; ya moví tu visita.')).toEqual(['rescheduled']);
  });

  it('plain answers claim nothing', () => {
    expect(claimedActions('El departamento está en venta por $3,500,000 MXN y tiene 3 recámaras.')).toEqual([]);
  });

  it('English booking claims without book_appointment are unbacked; with it, backed', () => {
    for (const text of [
      'Your visit is booked for Friday at 10:00.',
      'I just booked your viewing for Thursday.',
      "You're all set for Friday at 5 pm.",
      'See you on Monday.',
    ]) {
      expect(unbackedClaims(text, NOTHING)).toEqual(['booked']);
      expect(unbackedClaims(text, { ...NOTHING, booked: true })).toEqual([]);
    }
  });

  it('English reschedule and cancel claims need their tool', () => {
    for (const text of ['I moved your visit to Friday.', 'Your visit has been rescheduled for Monday.']) {
      expect(unbackedClaims(text, NOTHING)).toEqual(['rescheduled']);
      expect(unbackedClaims(text, { ...NOTHING, rescheduled: true })).toEqual([]);
    }
    for (const text of ['I cancelled your visit for Thursday.', 'Your viewing was canceled.']) {
      expect(unbackedClaims(text, NOTHING)).toEqual(['cancelled']);
      expect(unbackedClaims(text, { ...NOTHING, cancelled: true })).toEqual([]);
    }
  });

  it('English handoff claims without handoff are unbacked; a handoff or a booking backs them', () => {
    for (const text of [
      'An agent will contact you shortly.',
      'Our advisor will call you here.',
      "I've notified an advisor about your request.",
      "I'm connecting you with an agent.",
    ]) {
      expect(unbackedClaims(text, NOTHING)).toEqual(['handed_off']);
      expect(unbackedClaims(text, { ...NOTHING, handedOff: true })).toEqual([]);
      expect(unbackedClaims(text, { ...NOTHING, booked: true })).toEqual([]);
    }
  });

  it('English send claims without a link are unbacked; a link in the reply backs them', () => {
    for (const text of ['I just sent you the photos.', "I've shared the brochure with you.", 'Here are the photos.']) {
      expect(unbackedClaims(text, NOTHING)).toEqual(['sent']);
    }
    expect(unbackedClaims('Here are the photos: https://example.test/fotos', NOTHING)).toEqual([]);
    expect(unbackedClaims('I just sent you the photos.', { ...NOTHING, sent: true })).toEqual([]);
  });

  it('English opt-out claims without opt_out are unbacked', () => {
    for (const text of ["You've been removed from our list.", "We won't message you again."]) {
      expect(unbackedClaims(text, NOTHING)).toEqual(['opted_out']);
      expect(unbackedClaims(text, { ...NOTHING, optedOut: true })).toEqual([]);
    }
  });

  it('English questions, conditions, negations and offers claim nothing', () => {
    for (const text of [
      'Would you like me to book your visit for Friday?',
      'Your visit is booked as soon as you confirm the time.',
      'Once you pick a time, your visit is booked.',
      "I haven't booked your visit yet.",
      "Your visit isn't scheduled yet.",
      'There is no visit booked.',
      'I can book your visit for Friday.',
      "I'll book it for Friday if you want.",
      'I will call you tomorrow.',
    ]) {
      expect(claimedActions(text)).toEqual([]);
    }
  });

  it('an English reminder with forget, worry or miss is a booking claim; a real negation is not', () => {
    expect(claimedActions("Don't forget your visit booked for Monday.")).toEqual(['booked']);
    expect(claimedActions("Don't worry, your visit booked for Monday is set.")).toEqual(['booked']);
    expect(claimedActions("Don't miss your visit booked for Monday.")).toEqual(['booked']);
    expect(claimedActions("There isn't a new visit booked yet.")).toEqual([]);
    expect(claimedActions("I haven't booked a visit.")).toEqual([]);
  });

  it('English handoff and address promises, and virtual tours, claim nothing', () => {
    expect(claimedActions('An agent will confirm the address with you.')).toEqual([]);
    expect(claimedActions('An agent will contact you with the exact location.')).toEqual([]);
    expect(claimedActions('Here is the virtual tour link: https://example.test/tour')).toEqual([]);
    expect(claimedActions('Your virtual tour is confirmed.')).toEqual([]);
    expect(claimedActions('The home was reserved last week.')).toEqual([]);
  });

  it('English negated reschedule and cancel claims claim nothing', () => {
    expect(claimedActions("I haven't moved your visit; it stays on Thursday.")).toEqual([]);
    expect(claimedActions("I didn't cancel your viewing.")).toEqual([]);
  });

  it('English booked phrasings from real replies are caught when nothing was booked', () => {
    for (const text of [
      'Your visit to Nivel 9 is booked for Friday.',
      'Your viewing on Friday at 10 has been confirmed.',
      'All booked for Friday!',
      'I have booked you in for Friday at 10.',
      'You are booked for Friday.',
      'Your visit is booked, let me know if anything changes.',
    ]) {
      expect(unbackedClaims(text, NOTHING)).toEqual(['booked']);
      expect(unbackedClaims(text, { ...NOTHING, booked: true })).toEqual([]);
    }
  });

  it('English rescheduled and cancelled phrasings with a short gap are caught', () => {
    expect(unbackedClaims('Your visit to Nivel 9 has been moved to Monday.', NOTHING)).toEqual(['rescheduled']);
    expect(unbackedClaims('Your viewing on Friday at 10 was cancelled.', NOTHING)).toEqual(['cancelled']);
  });

  it('English handoff phrasings from real replies are caught without a handoff', () => {
    for (const text of [
      'An agent will be in touch soon.',
      'An agent will follow up with you.',
      "I've passed your contact details to an agent.",
      "I've let an agent know.",
    ]) {
      expect(unbackedClaims(text, NOTHING)).toEqual(['handed_off']);
      expect(unbackedClaims(text, { ...NOTHING, handedOff: true })).toEqual([]);
    }
  });

  it('purpose clauses, handoff offers and asks back claim nothing', () => {
    for (const text of [
      'To get your visit booked, tell me a day.',
      'Para dejar tu visita agendada, dime un día.',
      'If you want, an agent will call you.',
      'An agent will call you if you prefer.',
      'Si quieres, un agente te llamará.',
      'Si lo prefieres, un asesor te contactará.',
    ]) {
      expect(claimedActions(text)).toEqual([]);
    }
  });

  it('conditions other than offers still leave a handoff claim', () => {
    expect(claimedActions('An agent will call you when you pick a time.')).toEqual(['handed_off']);
    expect(claimedActions('An agent will call you if the owner agrees.')).toEqual(['handed_off']);
    expect(claimedActions('Cuando elijas una hora, un agente te llamará.')).toEqual(['handed_off']);
  });

  it('unbooked, unconfirmed and merely noted visits claim nothing', () => {
    for (const text of [
      'Your visit to Nivel 9 is not booked yet.',
      "Your visit to Nivel 9 hasn't been confirmed.",
      'Your visit request for Friday is noted.',
      'I can ask an agent to follow up with you.',
      'Once you pick a time, your visit is booked.',
    ]) {
      expect(claimedActions(text)).not.toContain('booked');
      expect(claimedActions(text)).not.toContain('handed_off');
    }
  });
});
