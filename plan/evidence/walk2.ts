import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { BASE, click, currentUrl, dbScalar, fill, openView, waitForUrl } from '../../apps/panel/e2e/lib.ts';

const runId = `main-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const dir = `${import.meta.dir}`;
mkdirSync(dir, { recursive: true });
const tape = `${dir}/${runId}.steps.jsonl`;
const devPid = '/home/agent/temari-staging/state/dev.pid';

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

async function walkStep<T>(
  name: string,
  note: string,
  assertion: string,
  fn: () => Promise<T>,
  view?: Bun.WebView,
) {
  log({ step: name, note, assertion, status: 'start' });
  const started = Date.now();
  try {
    const detail = await fn();
    log({ step: name, status: 'pass', ms: Date.now() - started, detail: detail ?? null });
    return detail;
  } catch (error) {
    let screenshot: string | null = null;
    if (view) {
      try { screenshot = await shot(view, `${name}-fail`); } catch { /* tape still matters */ }
    }
    log({ step: name, status: 'fail', ms: Date.now() - started, error: String(error), screenshot });
    throw error;
  }
}

const view = openView();
let outcome = 'pass';
log({ event: 'start', mode: 'main', base: BASE });
try {
  await walkStep('port-owner', 'Check who owns the shared ports after pnpm main',
    'staging api/panel/landing are running and no dev watcher PID remains', async () => {
      const proc = Bun.spawn([
        'docker', 'compose', '-p', 'temari-staging', 'ps',
        '--services', '--filter', 'status=running',
      ], { stdout: 'pipe', stderr: 'pipe' });
      const services = (await new Response(proc.stdout).text()).split('\n').map((s) => s.trim()).filter(Boolean);
      const missing = ['api', 'panel', 'landing'].filter((s) => !services.includes(s));
      if (missing.length) throw new Error(`Staging services missing: ${missing.join(', ')}`);
      if (existsSync(devPid)) throw new Error('Dev watcher PID still exists');
      return services;
    });

  const email = `prove-main-${crypto.randomUUID()}@ejemplo.test`;
  await walkStep('waitlist-submit', 'Join the waitlist through the same landing URL',
    'the success message appears and the staging database has exactly one row', async () => {
      await view.navigate('http://localhost:8081/');
      const fields = await view.evaluate(
        `Array.from(document.querySelectorAll('#waitlist-form input')).map(i => ({ name: i.name, type: i.type }))`,
      ) as { name: string; type: string }[];
      if (JSON.stringify(fields) !== JSON.stringify([{ name: 'email', type: 'email' }])) {
        throw new Error(`Unexpected fields: ${JSON.stringify(fields)}`);
      }
      await view.evaluate(`document.getElementById('waitlist-email').scrollIntoView({ block: 'center' })`);
      await fill(view, 'Correo electrónico (obligatorio)', email);
      await click(view, 'button', 'Unirme a la lista de espera');
      await waitUntil(view, `document.getElementById('waitlist-success')?.hidden === false`, 'landing success message');
      const text = await view.evaluate(`document.getElementById('waitlist-success').textContent.trim()`) as string;
      if (!text.includes('¡Listo! Te escribiremos cuando haya lugar.')) throw new Error(`Wrong success text: ${text}`);
      const stored = await waitDb(
        `select count(*) from waitlist_entries where email = '${email}'`, '1', 'staging waitlist rows',
      );
      await shot(view, 'waitlist-success');
      return { email, stored };
    }, view);

  await walkStep('panel-waitlisted', 'Open the panel root after takeover and try a non-allowlisted email',
    'it redirects to /login, waitlists the stranger, and the served bundle targets landing :8081', async () => {
      await view.navigate(`${BASE}/`);
      await waitForUrl(view, `${BASE}/login`);
      const stranger = `prove-main-${crypto.randomUUID()}@ejemplo.test`;
      await fill(view, 'Correo electrónico', stranger);
      await click(view, 'button', 'Enviar código');
      await waitUntil(view,
        `Array.from(document.querySelectorAll('[role=status]')).some(e => e.textContent.includes('Tu correo aún no tiene acceso'))`,
        'waitlist status');
      const bundleCheck = await view.evaluate(`(async () => {
        const html = await (await fetch('${BASE}/')).text();
        const src = html.match(/<script[^>]+src="([^"]+\.js)"/)?.[1];
        if (!src) return { src: null, hasLanding: false, hasApi: false };
        const js = await (await fetch(new URL(src, '${BASE}/'))).text();
        return { src, hasLanding: js.includes('http://localhost:8081'), hasApi: js.includes('http://localhost:3000') };
      })()`) as { src: string | null; hasLanding: boolean; hasApi: boolean };
      if (!bundleCheck.hasLanding || !bundleCheck.hasApi) {
        throw new Error(`Stale build URLs: ${JSON.stringify(bundleCheck)}`);
      }
      if (await currentUrl(view) !== `${BASE}/login`) throw new Error(`Unexpected URL: ${await currentUrl(view)}`);
      await shot(view, 'panel-waitlisted');
      return { url: await currentUrl(view), bundleCheck, stranger };
    }, view);

  await walkStep('narrow-viewport', 'Shrink the browser to a phone viewport',
    'no horizontal overflow at 390px', async () => {
      await view.resize(390, 844);
      const size = await view.evaluate(`({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth })`) as { scroll: number; inner: number };
      if (size.scroll > size.inner + 1) throw new Error(`Horizontal overflow: ${JSON.stringify(size)}`);
      await shot(view, 'panel-narrow');
      return size;
    }, view);
} catch (error) {
  outcome = 'fail';
  console.error(`WALK FAILED: ${String(error)}`);
} finally {
  log({ event: 'end', outcome, tape });
  view.close();
}

console.log(JSON.stringify({ runId, outcome, tape }));
if (outcome !== 'pass') process.exit(1);
