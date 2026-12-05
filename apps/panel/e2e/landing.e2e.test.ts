import { expect, test } from 'bun:test';
import {
  byRole,
  click,
  dbScalar,
  expectAccessible,
  fill,
  openView,
  saveScreenshot,
  step,
} from './lib';

const LANDING = process.env.E2E_LANDING_URL ?? 'http://localhost:8081';

test('W5 landing waitlist asks only for an email and stores only an email', async () => {
  const view = openView();
  const email = `e2e-landing-${crypto.randomUUID()}@ejemplo.test`;
  try {
    await step(view, 'w5-form', async () => {
      await view.navigate(`${LANDING}/`);
      await byRole(view, 'textbox', 'Correo electrónico para recibir la información');
      const fields = await view.evaluate(
        `Array.from(document.querySelectorAll('#demo-chat-form input')).map((input) => ({ name: input.name, type: input.type }))`,
      ) as { name: string; type: string }[];
      expect(fields).toEqual([{ name: 'email', type: 'email' }]);
      await expectAccessible(view, 'w5 landing form');
      await saveScreenshot(view, 'w5-landing-form');
    });

    await step(view, 'w5-submit', async () => {
      await view.evaluate('document.getElementById("lista-de-espera").scrollIntoView({ block: "center" })');
      await fill(view, 'Correo electrónico para recibir la información', email);
      await click(view, 'button', 'Enviar');
      const success = '¡Listo! Te escribiremos cuando haya lugar.';
      const deadline = Date.now() + 10_000;
      while (!(await view.evaluate(
        `document.getElementById("demo-status")?.dataset.kind === "success" && (document.getElementById("demo-status")?.textContent ?? "").includes(${JSON.stringify(success)})`,
      ) as boolean)) {
        if (Date.now() >= deadline) throw new Error('No landing success message appeared');
        await Bun.sleep(100);
      }
      await expectAccessible(view, 'w5 landing success');
      await saveScreenshot(view, 'w5-landing-success');
    });

    await step(view, 'w5-db', async () => {
      const stored = await dbScalar(`select email from waitlist_entries where email = '${email}'`);
      expect(stored).toBe(email);
      const columns = await dbScalar(
        `select string_agg(column_name, ',' order by column_name) from information_schema.columns where table_name = 'waitlist_entries'`,
      );
      expect(columns).toBe('created_at,email,id');
    });
  } finally {
    view.close();
  }
});
