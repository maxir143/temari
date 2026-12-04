import { afterAll, expect, test } from 'bun:test';
import { BASE, byRole, click, currentUrl, expectAccessible, login, openView, step, waitForUrl } from './lib';

const email = `e2e-${Date.now()}@ejemplo.test`;
let view!: Bun.WebView;

afterAll(() => {
  view.close();
});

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
