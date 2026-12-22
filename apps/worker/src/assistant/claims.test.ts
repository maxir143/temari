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
});
