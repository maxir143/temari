import { afterAll, beforeAll, expect, test } from 'bun:test';
import {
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
    await waitForUrl(view, `${BASE}/ajustes/inicio`);
    await byRole(view, 'navigation', 'Secciones de ajustes');
    await expectAccessible(view, 'settings default tab');
  });

  const tabs = [
    { name: 'Disponibilidad', path: '/ajustes/disponibilidad' },
    { name: 'Webhooks', path: '/ajustes/webhooks' },
    { name: 'Inicio', path: '/ajustes/inicio' },
  ];
  for (const [index, tab] of tabs.entries()) {
    await step(view, `tabs-${index}`, async () => {
      await clickVisible('link', tab.name);
      await waitForUrl(view, `${BASE}${tab.path}`);
      await expectAccessible(view, `settings tab ${tab.name}`);
    });
  }
});

test('assistant name changes survive a reload', async () => {
  await openSettings('/ajustes/asistente', 'assistant-name');
  const name = `Asistente E2E ${crypto.randomUUID().slice(0, 8)}`;

  await step(view, 'assistant-name-save', async () => {
    await fill(view, 'Nombre del asistente', '');
    await fill(view, 'Nombre del asistente', name);
    await clickVisible('button', 'Guardar');
    await expectStatus('Cambios guardados.');
  });

  await step(view, 'assistant-name-reload', async () => {
    await view.reload();
    await waitForUrl(view, `${BASE}/ajustes/asistente`);
    const selector = await byRole(view, 'textbox', 'Nombre del asistente');
    const value = await view.evaluate(
      `document.querySelector(${JSON.stringify(selector)})?.value ?? ''`,
    ) as string;
    expect(value).toBe(name);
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
