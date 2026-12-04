import { afterAll, expect, test } from 'bun:test';
import {
  BASE,
  byRole,
  click,
  currentUrl,
  dbScalar,
  expectAccessible,
  fill,
  login,
  openView,
  saveScreenshot,
  statusTexts,
  step,
  waitForRoleCount,
  waitForUrl,
} from './lib';

// Fixed account allowlisted in scripts/e2e.sh (SIGNUP_ALLOWLIST is non-empty in W1).
const email = 'e2e-login@ejemplo.test';
const allowedEmail = 'e2e-allowed@ejemplo.test';
let view!: Bun.WebView;

afterAll(() => {
  view.close();
});

async function expectStatus(text: string, at: Bun.WebView): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (true) {
    if ((await statusTexts(at)).some((value) => value.includes(text))) return;
    if (Date.now() >= deadline) throw new Error(`No status or alert contains "${text}"`);
    await Bun.sleep(100);
  }
}

test('login/logout flow', async () => {
  view = openView();

  await step(view, 'login', () => login(view, email));

  await step(view, 'inbox', async () => {
    expect(await currentUrl(view)).toBe(`${BASE}/`);
    await byRole(view, 'region', 'Lista de leads');
  });

  await step(view, 'reload', async () => {
    await view.reload();
    await byRole(view, 'region', 'Lista de leads');
    expect(await currentUrl(view)).toBe(`${BASE}/`);
  });

  await step(view, 'logout', async () => {
    await click(view, 'button', 'Menú de usuario', { exact: false });
    // A floating menu portals outside the page landmarks; page-region checks do not apply.
    await expectAccessible(view, 'user menu', { disabledRules: ['region'] });
    await click(view, 'menuitem', 'Cerrar sesión');
    await waitForUrl(view, `${BASE}/login`);
    await byRole(view, 'textbox', 'Correo electrónico');
  });

  await step(view, 'redirect', async () => {
    await view.navigate(`${BASE}/`);
    await waitForUrl(view, `${BASE}/login`);
    await byRole(view, 'textbox', 'Correo electrónico');
  });
});

test('W1 waitlist at login: strangers are waitlisted, allowlisted emails reach the code', async () => {
  const stranger = openView();
  const deniedEmail = `e2e-waitlist-${crypto.randomUUID()}@ejemplo.test`;
  try {
    await step(stranger, 'w1-waitlist', async () => {
      await stranger.navigate(`${BASE}/login`);
      await fill(stranger, 'Correo electrónico', deniedEmail);
      await expectAccessible(stranger, 'w1 login before submit');
      await click(stranger, 'button', 'Enviar código');
      await expectStatus('Tu correo aún no tiene acceso. Te agregamos a la lista de espera y te avisaremos.', stranger);
      await waitForRoleCount(stranger, 'textbox', 'Código de 6 dígitos', 0);
      await expectAccessible(stranger, 'w1 waitlisted');
      await saveScreenshot(stranger, 'w1-waitlisted');
    });

    await step(stranger, 'w1-waitlist-db', async () => {
      const entries = await dbScalar(`select count(*) from waitlist_entries where email = '${deniedEmail}'`);
      const codes = await dbScalar(`select count(*) from otp_codes where email = '${deniedEmail}'`);
      expect(entries).toBe('1');
      expect(codes).toBe('0');
    });

    await step(stranger, 'w1-allowlisted', async () => {
      await stranger.navigate(`${BASE}/login`);
      await fill(stranger, 'Correo electrónico', allowedEmail);
      await click(stranger, 'button', 'Enviar código');
      await byRole(stranger, 'textbox', 'Código de 6 dígitos');
      await expectAccessible(stranger, 'w1 code step');
      await saveScreenshot(stranger, 'w1-code-step');
    });
  } finally {
    stranger.close();
  }
});
