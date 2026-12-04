import { afterAll, beforeAll, expect, test } from 'bun:test';
import {
  API,
  BASE,
  byRole,
  expectAccessible,
  fill,
  login,
  openView,
  statusTexts,
  step,
  waitForRoleCount,
  waitForUrl,
} from './lib';

// One account per file: OTP verify is limited to ten per minute per client IP.
const email = `e2e-settings-${crypto.randomUUID()}@ejemplo.test`;
// Reserved .invalid TLD: no real outbound traffic can reach this host.
const webhookUrl = 'https://temari-e2e.invalid/hook';
let view!: Bun.WebView;

beforeAll(async () => {
  view = openView();
  await step(view, 'settings-login', () => login(view, email));
});

afterAll(() => {
  view.close();
});

async function openSettings(path: string, stage: string): Promise<void> {
  await step(view, `${stage}-open`, async () => {
    await view.navigate(`${BASE}${path}`);
    await waitForUrl(view, `${BASE}${path}`);
    await byRole(view, 'navigation', 'Secciones de ajustes');
    await expectAccessible(view, `settings ${path}`);
  });
}

async function expectStatus(text: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (true) {
    if ((await statusTexts(view)).some((value) => value.includes(text))) return;
    if (Date.now() >= deadline) throw new Error(`No status or alert contains "${text}"`);
    await Bun.sleep(100);
  }
}

async function bodyText(): Promise<string> {
  return view.evaluate('document.body.innerText') as Promise<string>;
}

async function isChecked(selector: string): Promise<boolean> {
  return view.evaluate(
    `document.querySelector(${JSON.stringify(selector)})?.getAttribute('aria-checked') === 'true'`,
  ) as Promise<boolean>;
}

async function isEnabled(selector: string): Promise<boolean> {
  return view.evaluate(
    `document.querySelector(${JSON.stringify(selector)})?.disabled === false`,
  ) as Promise<boolean>;
}

/** bun's click needs the element inside the viewport; long settings forms scroll. */
async function clickVisible(role: string, name: string, options: { exact?: boolean } = {}): Promise<void> {
  const selector = await byRole(view, role, name, options);
  await view.evaluate(
    `document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'center' })`,
  );
  await view.click(selector);
}

test('settings tabs are reachable by name and change the URL', async () => {
  await step(view, 'tabs-start', async () => {
    await view.navigate(`${BASE}/ajustes`);
    await waitForUrl(view, `${BASE}/ajustes/fuentes`);
    await byRole(view, 'navigation', 'Secciones de ajustes');
    await expectAccessible(view, 'settings default tab');
  });

  const tabs = [
    { name: 'Disponibilidad', path: '/ajustes/disponibilidad' },
    { name: 'Webhooks', path: '/ajustes/webhooks' },
    { name: 'Fuentes y canales', path: '/ajustes/fuentes' },
  ];
  for (const [index, tab] of tabs.entries()) {
    await step(view, `tabs-${index}`, async () => {
      await clickVisible('link', tab.name);
      await waitForUrl(view, `${BASE}${tab.path}`);
      await expectAccessible(view, `settings tab ${tab.name}`);
    });
  }
});

test('source cards name their controls and Google Ads reveals its webhook URL and key', async () => {
  await openSettings('/ajustes/fuentes', 'sources');

  await step(view, 'sources-cards', async () => {
    for (const title of ['Meta Lead Ads', 'Gmail', 'Outlook', 'Google Ads', 'WhatsApp y SMS (Twilio)']) {
      await byRole(view, 'heading', title);
    }
  });

  await step(view, 'sources-oauth', async () => {
    for (const title of ['Meta Lead Ads', 'Gmail', 'Outlook']) {
      const connect = await byRole(view, 'button', `Conectar ${title}`);
      expect(await isEnabled(connect)).toBe(true);
    }
  });

  await step(view, 'sources-twilio', async () => {
    for (const label of [
      'Nombre',
      'SID de cuenta',
      'Token de autenticación',
      'Número de WhatsApp',
      'Número de SMS',
    ]) {
      await byRole(view, 'textbox', label);
    }
    expect(await isEnabled(await byRole(view, 'button', 'Conectar Twilio'))).toBe(true);
  });

  await step(view, 'sources-google-ads', async () => {
    await fill(view, 'Nombre de la conexión', `E2E ${crypto.randomUUID()}`);
    await clickVisible('button', 'Crear conexión');
    await expectStatus('Guarda esta clave');
    const revealed = (await statusTexts(view)).join(' ');
    expect(revealed).toContain('URL del webhook');
    expect(revealed).toContain(`${API}/v1/inbound/google_ads/`);
    expect(revealed).toContain('Clave');
    expect(revealed).toMatch(/tmrs_[A-Za-z0-9_-]{43}/);
    await byRole(view, 'button', 'Listo');
  });
});

test('availability changes survive a reload', async () => {
  await openSettings('/ajustes/disponibilidad', 'availability');
  let savedState = false;

  await step(view, 'availability-save', async () => {
    const monday = await byRole(view, 'switch', 'Activar Lunes');
    savedState = !(await isChecked(monday));
    await view.click(monday);
    expect(await isChecked(await byRole(view, 'switch', 'Activar Lunes'))).toBe(savedState);
    await clickVisible('button', 'Guardar');
    await expectStatus('Disponibilidad guardada.');
  });

  await step(view, 'availability-reload', async () => {
    await view.reload();
    await waitForUrl(view, `${BASE}/ajustes/disponibilidad`);
    expect(await isChecked(await byRole(view, 'switch', 'Activar Lunes'))).toBe(savedState);
  });
});

test('webhook secret is shown once, the row is listed and deletion is confirmed', async () => {
  await openSettings('/ajustes/webhooks', 'webhooks');

  await step(view, 'webhooks-open', async () => {
    await clickVisible('button', 'Nuevo webhook');
    await byRole(view, 'dialog', 'Nuevo webhook');
    await expectAccessible(view, 'new webhook dialog');
  });

  await step(view, 'webhooks-invalid-url', async () => {
    await fill(view, 'URL del webhook', 'http://127.0.0.1/x');
    await clickVisible('checkbox', 'Lead recibido', { exact: false });
    await clickVisible('button', 'Crear webhook');
    await expectStatus('La URL debe ser https y apuntar a un servidor público.');
    await expectAccessible(view, 'webhook invalid url');
  });

  let secret = '';
  await step(view, 'webhooks-create', async () => {
    await fill(view, 'URL del webhook', '');
    await fill(view, 'URL del webhook', webhookUrl);
    await clickVisible('button', 'Crear webhook');
    await byRole(view, 'heading', 'Tu webhook está listo');
    await expectAccessible(view, 'webhook secret card');
    const shown = (await bodyText()).match(/whsec_[A-Za-z0-9+/]{43}=/)?.[0];
    if (!shown) throw new Error('The one-time webhook secret was not shown');
    secret = shown;
    await clickVisible('button', 'Listo');
  });

  await step(view, 'webhooks-secret-gone', async () => {
    expect(await bodyText()).not.toContain(secret);
    await view.reload();
    await waitForUrl(view, `${BASE}/ajustes/webhooks`);
    await byRole(view, 'heading', webhookUrl);
    expect(await bodyText()).not.toContain(secret);
  });

  await step(view, 'webhooks-delete', async () => {
    await clickVisible('button', 'Eliminar');
    await byRole(view, 'dialog', 'Eliminar webhook');
    await expectAccessible(view, 'confirm delete webhook dialog');
    await clickVisible('button', 'Eliminar');
    await waitForRoleCount(view, 'heading', webhookUrl, 0);
    await view.reload();
    await waitForUrl(view, `${BASE}/ajustes/webhooks`);
    await byRole(view, 'button', 'Nuevo webhook');
    await waitForRoleCount(view, 'heading', webhookUrl, 0);
    expect(await bodyText()).toContain('Aún no tienes webhooks.');
  });
});
