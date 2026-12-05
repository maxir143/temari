import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  api,
  BASE,
  byRole,
  click,
  dbScalar,
  expectAccessible,
  fill,
  login,
  openView,
  step,
} from './lib';

// Fixed account allowlisted in scripts/e2e.sh; OTP verify is IP-rate-limited.
const simulatorEmail = 'e2e-simulator@ejemplo.test';

function escaped(value: string): string {
  return value.replaceAll("'", "''");
}

describe('simulador de lead', () => {
  let view!: Bun.WebView;

  beforeAll(async () => {
    view = openView();
    await step(view, 'simulator-login', () => login(view, simulatorEmail));
  });

  afterAll(() => {
    view.close();
  });

  test('responder como el lead guarda un mensaje entrante en el contacto reservado', async () => {
    const { leadId, reservedEmail } = await step(view, 'simulator-seed', async () => {
      const email = `sim-${crypto.randomUUID()}@example.com`;
      const { status, body } = await api(view, '/v1/commands/lead.ingest', {
        name: 'Lead Simulado',
        contacts: [{ kind: 'email', value: email }],
        source: 'api',
        source_ref: `e2e-sim-${crypto.randomUUID()}`,
      });
      expect(status).toBe(200);
      const id = (body as { lead_id?: string }).lead_id;
      if (typeof id !== 'string') throw new Error(`lead.ingest failed: ${JSON.stringify(body)}`);
      return { leadId: id, reservedEmail: email };
    });

    await step(view, 'simulator-open', async () => {
      await view.navigate(`${BASE}/simulador`);
      const { status, body } = await api(view, '/v1/commands/connection.list', {});
      expect(status).toBe(200);
      const items = (body as { items?: { kind?: string }[] }).items ?? [];
      if (!items.some((item) => item.kind === 'simulated')) {
        await click(view, 'button', 'Crear canal simulado');
        await view.evaluate(`(async () => {
          const deadline = Date.now() + 10_000;
          while (Date.now() < deadline) {
            if (!Array.from(document.querySelectorAll('button')).some(
              (button) => button.textContent?.trim() === 'Crear canal simulado',
            )) return true;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          throw new Error('Crear canal simulado did not disappear');
        })()`);
      }
    });

    const body = `Respuesta simulada ${crypto.randomUUID()}`;
    await step(view, 'simulator-reply', async () => {
      const select = await byRole(view, 'combobox', 'Lead');
      await view.evaluate(`(async () => {
        const select = document.querySelector(${JSON.stringify(select)});
        select.value = ${JSON.stringify(leadId)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await byRole(view, 'region', 'Responder como el lead');

      // El canal debe ser correo: la dirección reservada del lead es un email.
      const channel = await byRole(view, 'combobox', 'Canal');
      await view.evaluate(`(async () => {
        const select = document.querySelector(${JSON.stringify(channel)});
        select.value = 'email';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);

      await fill(view, 'Respuesta del lead', body);
      await click(view, 'button', 'Responder como el lead');
      await byRole(view, 'region', 'Conversación');
    });

    await step(view, 'simulator-db', async () => {
      let count = '0';
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        count = await dbScalar(
          `select count(*) from messages where body = '${escaped(body)}'`,
        );
        if (count === '1') break;
        await Bun.sleep(100);
      }
      expect(count).toBe('1');
      const direction = await dbScalar(
        `select direction from messages where body = '${escaped(body)}'`,
      );
      expect(direction).toBe('inbound');
      const address = await dbScalar(
        `select c.lead_address from conversations c
         join messages m on m.conversation_id = c.id
         where m.body = '${escaped(body)}'`,
      );
      expect(address).toBe(reservedEmail);
    });

    await step(view, 'simulator-transcript', async () => {
      const transcript = await view.evaluate(
        `document.body.innerText.includes(${JSON.stringify(body)})`,
      );
      expect(transcript).toBe(true);
    });

    await step(view, 'simulator-a11y', () => expectAccessible(view, 'simulador'));
  });
});
