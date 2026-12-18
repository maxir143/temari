import { afterAll, expect, test } from 'bun:test';
import {
  BASE,
  byRole,
  click,
  currentUrl,
  login,
  openView,
  step,
  waitForUrl,
} from './lib';

// Fixed account; OTP verify is IP-rate-limited.
const email = 'e2e-login@ejemplo.test';
let view!: Bun.WebView;

afterAll(() => {
  view.close();
});

test('login/logout flow', async () => {
  view = openView();

  await step(view, 'login', () => login(view, email));

  await step(view, 'inbox', async () => {
    expect(await currentUrl(view)).toBe(`${BASE}/conversaciones`);
    await byRole(view, 'region', 'Lista de leads');
  });

  await step(view, 'reload', async () => {
    await view.reload();
    await byRole(view, 'region', 'Lista de leads');
    expect(await currentUrl(view)).toBe(`${BASE}/conversaciones`);
  });

  await step(view, 'logout', async () => {
    expect(await view.evaluate(`document.querySelector('header')?.textContent?.includes('E2e Login') ?? false`)).toBe(true);
    await click(view, 'button', 'Cerrar sesión');
    await waitForUrl(view, `${BASE}/login`);
    await byRole(view, 'textbox', 'Correo electrónico');
  });

  await step(view, 'redirect', async () => {
    await view.navigate(`${BASE}/`);
    await waitForUrl(view, `${BASE}/login`);
    await byRole(view, 'textbox', 'Correo electrónico');
  });
});

