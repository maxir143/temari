import { describe, expect, it } from 'vitest';
import { assistantActor, apiKeyActor, integrationActor, systemActor, userActor } from './test-support.ts';
import { canSend, detectOptOutIntent, type CanSendInput } from './policy.ts';

const now = new Date('2026-12-03T18:00:00.000Z');

function sendInput(overrides: Partial<CanSendInput> = {}): CanSendInput {
  return {
    channel: 'whatsapp',
    actor: apiKeyActor,
    assistantState: 'active',
    leadStage: 'new',
    optOutRequestedAt: null,
    lastInboundAt: new Date('2026-12-03T17:30:00.000Z'),
    now,
    ...overrides,
  };
}

describe('detectOptOutIntent', () => {
  it.each([
    'baja',
    'BAJA',
    'Baja por favor',
    '  alto  ',
    'alto',
    'STOP',
    'stop.',
    'cancelar',
    'unsubscribe',
    'darme de baja',
    'DARME DE BAJA',
    'BÁJA por favor',
    'stop!',
    'baja por favor, ya no quiero recibir mensajes',
    'ÁLTO',
    'CÁNCELAR por favor',
    'unsubscribe please',
  ])('accepts %s', (text) => {
    expect(detectOptOutIntent(text)).toBe(true);
  });

  it.each([
    '',
    'hola',
    'no quiero parar de ver casas',
    'Hola, quiero bajar el precio',
    'Bajan el precio?',
    'Bajada de precio',
    'bajada',
    'Altos de Chapultepec',
    'estoy alto de ánimo',
    'por favor no me unsubscribe todavía',
    'me encanta este stop',
    'stopper',
    'la baja de precio está buena',
    'Hola baja',
    'no me des de baja',
    'stock',
  ])('rejects %s', (text) => {
    expect(detectOptOutIntent(text)).toBe(false);
  });
});

describe('canSend', () => {
  it('blocks opted_out for every actor', () => {
    for (const actor of [assistantActor, apiKeyActor, userActor]) {
      expect(canSend(sendInput({ actor, assistantState: 'opted_out' }))).toEqual({
        ok: false,
        reason: 'opted_out',
      });
    }
  });

  it('blocks an open opt-out intent for the assistant but not for humans', () => {
    const optOutRequestedAt = new Date('2026-12-03T17:45:00.000Z');
    expect(canSend(sendInput({ actor: assistantActor, optOutRequestedAt }))).toEqual({
      ok: false,
      reason: 'opt_out_pending',
    });
    expect(canSend(sendInput({ actor: apiKeyActor, optOutRequestedAt }))).toEqual({ ok: true });
    expect(canSend(sendInput({ actor: userActor, optOutRequestedAt }))).toEqual({ ok: true });
  });

  it('blocks a trashed lead for the assistant but not for humans', () => {
    expect(canSend(sendInput({ actor: assistantActor, leadStage: 'trash' }))).toEqual({
      ok: false,
      reason: 'lead_trashed',
    });
    for (const actor of [apiKeyActor, userActor, integrationActor, systemActor]) {
      expect(canSend(sendInput({ actor, leadStage: 'trash' }))).toEqual({ ok: true });
    }
  });

  it.each(['handoff', 'paused'] as const)('blocks %s for the assistant but not for humans', (state) => {
    expect(canSend(sendInput({ actor: assistantActor, assistantState: state }))).toEqual({
      ok: false,
      reason: 'assistant_paused',
    });
    expect(canSend(sendInput({ actor: apiKeyActor, assistantState: state }))).toEqual({ ok: true });
  });

  it('requires a template outside the WhatsApp window, regardless of actor', () => {
    const stale = new Date('2026-12-01T18:00:00.000Z');
    expect(canSend(sendInput({ lastInboundAt: stale }))).toEqual({
      ok: false,
      reason: 'template_required',
    });
    expect(canSend(sendInput({ actor: userActor, lastInboundAt: stale }))).toEqual({
      ok: false,
      reason: 'template_required',
    });
    expect(canSend(sendInput({ lastInboundAt: stale, templateKey: 'welcome_v1' }))).toEqual({ ok: true });
    expect(canSend(sendInput({ lastInboundAt: stale, windowExempt: true }))).toEqual({ ok: true });
  });

  it('does not require a template for sms or email outside the window', () => {
    for (const channel of ['sms', 'email'] as const) {
      expect(canSend(sendInput({ channel, lastInboundAt: null }))).toEqual({ ok: true });
    }
  });

  it('applies the rules in order for the assistant', () => {
    const stale = new Date('2026-12-01T18:00:00.000Z');
    const blocked = { lastInboundAt: stale, optOutRequestedAt: now };

    expect(canSend(sendInput({
      ...blocked,
      actor: assistantActor,
      assistantState: 'opted_out',
    }))).toEqual({ ok: false, reason: 'opted_out' });
    expect(canSend(sendInput({
      ...blocked,
      actor: assistantActor,
      leadStage: 'trash',
    }))).toEqual({ ok: false, reason: 'lead_trashed' });
    expect(canSend(sendInput({
      ...blocked,
      actor: assistantActor,
      assistantState: 'handoff',
      leadStage: 'trash',
    }))).toEqual({ ok: false, reason: 'lead_trashed' });
    expect(canSend(sendInput({
      ...blocked,
      actor: assistantActor,
      assistantState: 'handoff',
    }))).toEqual({ ok: false, reason: 'opt_out_pending' });
    expect(canSend(sendInput({
      ...blocked,
      actor: assistantActor,
      assistantState: 'paused',
      optOutRequestedAt: null,
    }))).toEqual({ ok: false, reason: 'assistant_paused' });
    expect(canSend(sendInput({
      ...blocked,
      actor: assistantActor,
      optOutRequestedAt: null,
    }))).toEqual({ ok: false, reason: 'template_required' });
    // An open intent also beats the template rule.
    expect(canSend(sendInput({
      ...blocked,
      actor: assistantActor,
      templateKey: 'welcome_v1',
    }))).toEqual({ ok: false, reason: 'opt_out_pending' });
    expect(canSend(sendInput({
      ...blocked,
      actor: assistantActor,
      optOutRequestedAt: null,
      templateKey: 'welcome_v1',
    }))).toEqual({ ok: true });
  });

  it('applies the same opted_out rule to every actor type', () => {
    for (const actor of [assistantActor, apiKeyActor, userActor, integrationActor, systemActor]) {
      expect(canSend(sendInput({
        actor,
        assistantState: 'opted_out',
        optOutRequestedAt: now,
        lastInboundAt: null,
      }))).toEqual({ ok: false, reason: 'opted_out' });
    }
  });

  it.each([apiKeyActor, userActor, integrationActor, systemActor])(
    'lets $type skip intent and pause checks but still require a template',
    (actor) => {
      const stale = new Date('2026-12-01T18:00:00.000Z');
      const state = { assistantState: 'handoff' as const, optOutRequestedAt: now, lastInboundAt: stale };
      expect(canSend(sendInput({ actor, ...state }))).toEqual({ ok: false, reason: 'template_required' });
      expect(canSend(sendInput({ actor, ...state, templateKey: 'welcome_v1' }))).toEqual({ ok: true });
    },
  );
});
