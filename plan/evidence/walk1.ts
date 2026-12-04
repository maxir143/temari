import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import {
  BASE,
  byRole,
  click,
  currentUrl,
  dbScalar,
  fill,
  openView,
  waitForUrl,
} from '../../apps/panel/e2e/lib.ts';

const runId = `dev-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const dir = `${import.meta.dir}`;
mkdirSync(dir, { recursive: true });
const tape = `${dir}/${runId}.steps.jsonl`;

const log = (event: Record<string, unknown>) => {
  appendFileSync(tape, `${JSON.stringify({ runId, at: new Date().toISOString(), ...event })}\n`);
};

async function shot(view: Bun.WebView, name: string): Promise<string> {
  const path = `${dir}/${runId}-${name}.png`;
  await Bun.write(path, await view.screenshot({ format: 'png' }));
  return path;
}

async function waitUntil(view: Bun.WebView, expression: string, label: string, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await view.evaluate(expression)) return;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
    await Bun.sleep(100);
  }
}

async function waitDb(sql: string, expected: string, label: string, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await dbScalar(sql);
    if (value === expected) return value;
    if (Date.now() >= deadline) throw new Error(`Expected ${label} = ${expected}, got ${value}`);
    await Bun.sleep(100);
  }
}

async function otpFromDevLog(email: string): Promise<string> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    let lines: string[] = [];
    try {
      lines = readFileSync('/tmp/temari-dev.log', 'utf8').split('\n').filter((l) => l.includes('MAIL> ')).reverse();
    } catch {
      // Worker has not printed anything yet.
    }
    for (const line of lines) {
      let mail: { to?: unknown; text?: unknown };
      try {
        mail = JSON.parse(line.slice(line.indexOf('MAIL> ') + 6));
      } catch {
        continue;
      }
      if (mail.to !== email || typeof mail.text !== 'string') continue;
      const code = mail.text.match(/[0-9]{6}/)?.[0];
      if (code) return code;
    }
    if (Date.now() >= deadline) throw new Error(`No OTP for ${email} in /tmp/temari-dev.log`);
    await Bun.sleep(500);
  }
}

async function walkStep(
  view: Bun.WebView,
  name: string,
  note: string,
  assertion: string,
  fn: () => Promise<unknown>,
) {
  log({ step: name, note, assertion, status: 'start' });
  const started = Date.now();
  try {
    const detail = await fn();
    log({ step: name, status: 'pass', ms: Date.now() - started, detail: detail ?? null });
    return detail;
  } catch (error) {
    let screenshot: string | null = null;
    try { screenshot = await shot(view, `${name}-fail`); } catch { /* tape still matters */ }
    log({ step: name, status: 'fail', ms: Date.now() - started, error: String(error), screenshot });
    throw error;
  }
}

const view = openView();
let outcome = 'pass';
log({ event: 'start', mode: 'dev', base: BASE });
try {
  await walkStep(view, 'landing-form', 'Open the landing page and inspect the waitlist form',
    'the only field is an email input', async () => {
      await view.navigate('http://localhost:8081/');
      const fields = await view.evaluate(
        `Array.from(document.querySelectorAll('#waitlist-form input')).map(i => ({ name: i.name, type: i.type }))`,
      ) as { name: string; type: string }[];
      if (JSON.stringify(fields) !== JSON.stringify([{ name: 'email', type: 'email' }])) {
        throw new Error(`Unexpected fields: ${JSON.stringify(fields)}`);
      }
      await shot(view, 'landing-form');
      return fields;
    });

  await walkStep(view, 'invalid-email', 'Try to submit an invalid email',
    'native validation blocks it and the success message stays hidden', async () => {
      await view.evaluate(`document.getElementById('waitlist-email').scrollIntoView({ block: 'center' })`);
      await fill(view, 'Correo electrónico (obligatorio)', 'not-an-email');
      await click(view, 'button', 'Unirme a la lista de espera');
      const state = await view.evaluate(`(() => {
        const input = document.getElementById('waitlist-email');
        return { valid: input.validity.valid, typeMismatch: input.validity.typeMismatch,
                 successHidden: document.getElementById('waitlist-success').hidden };
      })()`) as { valid: boolean; typeMismatch: boolean; successHidden: boolean };
      if (state.valid || !state.typeMismatch || !state.successHidden) {
        throw new Error(`Invalid email was not blocked: ${JSON.stringify(state)}`);
      }
      return state;
    });

  const waitEmail = `prove-dev-${crypto.randomUUID()}@ejemplo.test`;
  await walkStep(view, 'waitlist-submit', 'Join the waitlist with a fresh dev email',
    'the success message appears and the dev database has exactly one row', async () => {
      // Native validation can swallow the Backspaces inside fill(); start clean.
      await view.reload();
      await view.evaluate(`document.getElementById('waitlist-email').scrollIntoView({ block: 'center' })`);
      await fill(view, 'Correo electrónico (obligatorio)', waitEmail);
      await click(view, 'button', 'Unirme a la lista de espera');
      await waitUntil(view, `document.getElementById('waitlist-success')?.hidden === false`, 'landing success message');
      const text = await view.evaluate(`document.getElementById('waitlist-success').textContent.trim()`) as string;
      if (!text.includes('¡Listo! Te escribiremos cuando haya lugar.')) throw new Error(`Wrong success text: ${text}`);
      const stored = await waitDb(
        `select count(*) from waitlist_entries where email = '${waitEmail}'`, '1', 'dev waitlist rows',
      );
      await shot(view, 'waitlist-success');
      return { email: waitEmail, stored };
    });

  const loginEmail = `prove-dev-${crypto.randomUUID()}@ejemplo.test`;
  await walkStep(view, 'panel-login', 'Log into the panel from the same browser',
    'the inbox region is visible at / after login and after reload', async () => {
      await view.navigate(`${BASE}/login`);
      await fill(view, 'Correo electrónico', loginEmail);
      await click(view, 'button', 'Enviar código');
      const code = await otpFromDevLog(loginEmail);
      await fill(view, 'Código de 6 dígitos', code);
      await click(view, 'button', 'Entrar');

      const accountField = await byRole(view, 'textbox', 'Nombre de la inmobiliaria', {}, 5_000)
        .catch(() => null);
      if (accountField) {
        await fill(view, 'Nombre de la inmobiliaria', 'Prove Dev Inmobiliaria');
        await click(view, 'combobox', 'País');
        await click(view, 'option', 'México');
        await click(view, 'combobox', 'Zona horaria');
        await click(view, 'option', 'Ciudad de México');
        await click(view, 'button', 'Crear cuenta');
      }
      await waitForUrl(view, `${BASE}/`);
      await byRole(view, 'region', 'Lista de leads');
      await view.reload();
      await byRole(view, 'region', 'Lista de leads');
      if (await currentUrl(view) !== `${BASE}/`) throw new Error(`Unexpected URL: ${await currentUrl(view)}`);
      await shot(view, 'panel-inbox');
      return { email: loginEmail, createdAccount: !!accountField };
    });

  await walkStep(view, 'narrow-viewport', 'Shrink the browser to a phone viewport',
    'no horizontal overflow at 390px', async () => {
      await view.resize(390, 844);
      const size = await view.evaluate(`({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth })`) as { scroll: number; inner: number };
      if (size.scroll > size.inner + 1) throw new Error(`Horizontal overflow: ${JSON.stringify(size)}`);
      await shot(view, 'panel-narrow');
      return size;
    });
} catch (error) {
  outcome = 'fail';
  console.error(`WALK FAILED: ${String(error)}`);
} finally {
  log({ event: 'end', outcome, tape });
  view.close();
}

console.log(JSON.stringify({ runId, outcome, tape }));
if (outcome !== 'pass') process.exit(1);
