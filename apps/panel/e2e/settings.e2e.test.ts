import { afterAll, beforeAll, expect, test } from 'bun:test';
import {
  API,
  BASE,
  byRole,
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

// Fixed account allowlisted in scripts/e2e.sh; OTP verify is IP-rate-limited.
const email = 'e2e-settings@ejemplo.test';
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
    `(() => { const node = document.querySelector(${JSON.stringify(selector)});
      return node?.getAttribute('aria-checked') === 'true' || node?.checked === true; })()`,
  ) as Promise<boolean>;
}

async function isEnabled(selector: string): Promise<boolean> {
  return view.evaluate(
    `document.querySelector(${JSON.stringify(selector)})?.disabled === false`,
  ) as Promise<boolean>;
}

/** bun's click needs the element inside the viewport; long settings forms scroll. */
async function clickVisible(role: string, name: string, options: { exact?: boolean } = {}): Promise<string> {
  const selector = await byRole(view, role, name, options);
  await view.evaluate(
    `document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'center' })`,
  );
  await view.click(selector);
  return selector;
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
    await clickVisible('button', 'Configurar Twilio');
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
    await clickVisible('button', 'Cerrar');
  });

  await step(view, 'sources-google-ads', async () => {
    await clickVisible('button', 'Configurar Google Ads');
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

test('W3 sources rows align at 1440x900 and the Google Ads secret survives Escape', async () => {
  view.resize(1440, 900);
  await step(view, 'w3-sources-open', async () => {
    await view.navigate(`${BASE}/ajustes/fuentes`);
    await waitForUrl(view, `${BASE}/ajustes/fuentes`);
    await byRole(view, 'navigation', 'Secciones de ajustes');
    await byRole(view, 'heading', 'Anuncios');
    await saveScreenshot(view, 'w3-sources-full', true);
  });

  await step(view, 'w3-groups-and-rows', async () => {
    for (const heading of ['Anuncios', 'Mensajería', 'Correo']) {
      await byRole(view, 'heading', heading);
    }
    const rows = await view.evaluate('document.querySelectorAll("h3[title]").length') as number;
    expect(rows).toBe(5);
    await expectAccessible(view, 'w3 sources rows');
  });

  await step(view, 'w3-action-alignment', async () => {
    const buttons = [
      'Conectar Meta Lead Ads',
      'Configurar Google Ads',
      'Configurar Twilio',
      'Conectar Gmail',
      'Conectar Outlook',
    ];
    const xs: number[] = [];
    for (const name of buttons) {
      const selector = await byRole(view, 'button', name);
      xs.push(await view.evaluate(
        `document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().x`,
      ) as number);
    }
    for (const x of xs) expect(Math.abs(x - xs[0]!)).toBeLessThanOrEqual(2);
  });

  await step(view, 'w3-google-ads-dialog', async () => {
    await clickVisible('button', 'Configurar Google Ads');
    await byRole(view, 'dialog', 'Configurar Google Ads');
    await expectAccessible(view, 'w3 google ads dialog');
    await fill(view, 'Nombre de la conexión', `E2E ${crypto.randomUUID()}`);
    await clickVisible('button', 'Crear conexión');
    await expectStatus('Guarda esta clave');
    const shown = (await statusTexts(view)).join(' ');
    expect(shown).toContain('URL del webhook');
    expect(shown).toMatch(/tmrs_[A-Za-z0-9_-]{43}/);
    await expectAccessible(view, 'w3 google ads secret');
    await view.press('Escape');
    await byRole(view, 'dialog', 'Configurar Google Ads');
    await clickVisible('button', 'Listo');
    await waitForRoleCount(view, 'dialog', 'Configurar Google Ads', 0);
  });
});

test('W4 webhook events are grouped and two checked events can be created', async () => {
  await openSettings('/ajustes/webhooks', 'w4-webhooks');
  const url = `https://temari-e2e-w4-${crypto.randomUUID()}.invalid/hook`;

  await step(view, 'w4-event-groups', async () => {
    await clickVisible('button', 'Nuevo webhook');
    await byRole(view, 'dialog', 'Nuevo webhook');
    // Chrome exposes these CSS-uppercased headings with uppercase accessible names.
    for (const heading of ['Leads', 'Citas', 'Mensajes', 'Bajas', 'Sistema']) {
      await byRole(view, 'heading', heading, { ignoreCase: true });
    }
    await expectAccessible(view, 'w4 new webhook dialog');
  });

  await step(view, 'w4-no-events', async () => {
    await clickVisible('button', 'Crear webhook');
    await expectStatus('Elige al menos un evento.');
    await expectAccessible(view, 'w4 no events error');
  });

  await step(view, 'w4-two-events', async () => {
    const first = await clickVisible('checkbox', 'Lead recibido', { exact: false });
    const second = await clickVisible('checkbox', 'Cita agendada', { exact: false });
    expect(await isChecked(first)).toBe(true);
    expect(await isChecked(second)).toBe(true);
    await expectAccessible(view, 'w4 events checked');
  });

  await step(view, 'w4-create', async () => {
    await fill(view, 'URL del webhook', url);
    await clickVisible('button', 'Crear webhook');
    await byRole(view, 'heading', 'Tu webhook está listo');
    await expectAccessible(view, 'w4 webhook created');
    await saveScreenshot(view, 'w4-webhooks-dialog');
    await clickVisible('button', 'Listo');
    await waitForRoleCount(view, 'heading', 'Tu webhook está listo', 0);
  });

  await step(view, 'w4-cleanup', async () => {
    await byRole(view, 'heading', url);
    await clickVisible('button', 'Eliminar');
    await byRole(view, 'dialog', 'Eliminar webhook');
    await clickVisible('button', 'Eliminar');
    await waitForRoleCount(view, 'heading', url, 0);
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
