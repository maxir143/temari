import { mkdirSync, readFileSync } from 'node:fs';

const axeSource: string = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const injectedViews = new WeakSet<Bun.WebView>();

type AxeViolation = {
  id: string;
  impact: string | null;
  nodes: { target: (string | string[])[]; html: string; message: string }[];
};

type AccessibleOptions = { disabledRules?: string[] };

/** Injects axe once per view (also on later navigations) and fails with every violation. */
export async function expectAccessible(
  view: Bun.WebView,
  label: string,
  { disabledRules = [] }: AccessibleOptions = {},
): Promise<void> {
  if (!injectedViews.has(view)) {
    await view.cdp('Page.addScriptToEvaluateOnNewDocument', { source: axeSource });
    await view.cdp('Runtime.evaluate', { expression: axeSource });
    injectedViews.add(view);
  }
  // axe reads computed color mid-fade; infinite loops (typing dots) never finish, so skip them.
  await view.evaluate(`Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))).then(() => true)`);
  const rules = Object.fromEntries(disabledRules.map((id) => [id, { enabled: false }]));
  await step(view, `a11y-${label.replace(/[^a-z0-9-]+/gi, '-')}`, async () => {
    const violations = await view.evaluate(`(async () => {
      const result = await window.axe.run(document, {
        runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'],
        rules: ${JSON.stringify(rules)},
      });
      return result.violations.map(({ id, impact, nodes }) => ({
        id,
        impact,
        nodes: nodes.map(({ target, html, any }) => ({
          target,
          html: html.slice(0, 160),
          message: any[0]?.message ?? '',
        })),
      }));
    })()`) as AxeViolation[];
    if (violations.length === 0) return;
    const details = violations.flatMap((violation) => violation.nodes.map((node) => {
      const targets = node.target.map((target) =>
        Array.isArray(target) ? target.join(' ') : target,
      ).join(', ');
      return `- ${violation.id} [${violation.impact ?? 'unknown'}] ${targets}: ${node.message} — ${node.html}`;
    }));
    throw new Error(`Accessibility violations at ${label}:\n${details.join('\n')}`);
  });
}

export const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
export const API = process.env.E2E_API_URL ?? 'http://localhost:3100';
const COMPOSE_PROJECT = process.env.E2E_COMPOSE_PROJECT ?? 'temari-e2e';

const artifacts = `${import.meta.dir}/artifacts`;
const defaultTimeout = 10_000;
let marker = 0;
let stepMarker = 0;

/** Runs SQL as the compose Postgres superuser; returns stripped stdout. */
export async function dbScalar(sql: string): Promise<string> {
  const proc = Bun.spawn([
    'docker', 'compose', '-p', COMPOSE_PROJECT, 'exec', '-T', 'postgres', 'sh', '-c',
    'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atqc "$1"', 'sh', sql,
  ], { stdout: 'pipe', stderr: 'pipe' });
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (await proc.exited !== 0) throw new Error(`SQL failed (${sql}): ${err.trim()}`);
  return out.trim();
}

/** Explicit screenshot (optionally full page); `step` also writes one for every stage. */
export async function saveScreenshot(
  view: Bun.WebView,
  name: string,
  fullPage = false,
): Promise<string> {
  mkdirSync(artifacts, { recursive: true });
  const path = `${artifacts}/${name}.png`;
  if (!fullPage) {
    await Bun.write(path, await view.screenshot());
    return path;
  }
  const size = await view.evaluate(`({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight })`) as { width: number; height: number };
  const { data } = await view.cdp('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: size.width, height: size.height, scale: 1 },
  });
  await Bun.write(path, Buffer.from(data, 'base64'));
  return path;
}

export function openView(): Bun.WebView {
  return new Bun.WebView({ width: 1280, height: 800 });
}

/** Commands run from the page so the logged-in session cookie seeds the account. */
export async function api(
  view: Bun.WebView,
  path: string,
  body: unknown,
): Promise<{ status: number; body: unknown }> {
  const expression = `(async () => {
    const response = await fetch(${JSON.stringify(`${API}${path}`)}, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: ${JSON.stringify(JSON.stringify(body))},
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  })()`;
  return view.evaluate(expression) as Promise<{ status: number; body: unknown }>;
}

type RoleOptions = { exact?: boolean; ignoreCase?: boolean };

function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

async function accessibleNodes(
  view: Bun.WebView,
  role: string,
  name: string,
  options: RoleOptions = {},
) {
  await view.cdp('Accessibility.enable', {});
  const { root } = await view.cdp('DOM.getDocument', {});
  const query: { backendNodeId: number; role: string; accessibleName?: string } = {
    backendNodeId: root.backendNodeId,
    role,
  };
  if (options.exact !== false && !options.ignoreCase) query.accessibleName = name;
  const { nodes } = await view.cdp('Accessibility.queryAXTree', query);
  const needle = normalizeText(name).toLowerCase();
  return (nodes ?? []).filter((node) => {
    if (!node.backendDOMNodeId || node.ignored) return false;
    if (options.exact !== false && !options.ignoreCase) return true;
    const actual = normalizeText(typeof node.name?.value === 'string' ? node.name.value : '').toLowerCase();
    return options.exact === false ? actual.includes(needle) : actual === needle;
  });
}

/** Finds one control by accessible role + name, marks it, and returns its CSS selector. */
export async function byRole(
  view: Bun.WebView,
  role: string,
  name: string,
  options: RoleOptions = {},
  timeoutMs = defaultTimeout,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const matches = await accessibleNodes(view, role, name, options);
    if (matches.length > 1) {
      throw new Error(`Expected exactly one ${role} named "${name}", found ${matches.length}`);
    }
    if (matches.length === 1) {
      const selector = `e2e-${++marker}`;
      const { nodeIds } = await view.cdp('DOM.pushNodesByBackendIdsToFrontend', {
        backendNodeIds: [matches[0].backendDOMNodeId],
      });
      const nodeId = nodeIds?.[0];
      if (!nodeId) throw new Error(`Could not mark ${role} named "${name}" for CDP`);
      await view.cdp('DOM.setAttributeValue', { nodeId, name: 'data-e2e', value: selector });
      return `[data-e2e="${selector}"]`;
    }
    if (Date.now() >= deadline) {
      throw new Error(`No ${role} named "${name}" appeared within ${timeoutMs}ms`);
    }
    await Bun.sleep(100);
  }
}

function isNoMatch(error: unknown): boolean {
  return error instanceof Error && / appeared within \d+ms$/.test(error.message);
}

export async function click(
  view: Bun.WebView,
  role: string,
  name: string,
  options: RoleOptions = {},
): Promise<void> {
  await view.click(await byRole(view, role, name, options));
}

/** Polls the accessibility tree; reduces flaky assertions on debounced filter results. */
export async function waitForRoleCount(
  view: Bun.WebView,
  role: string,
  name: string,
  expected: number,
  options: RoleOptions = {},
  timeoutMs = defaultTimeout,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let count = -1;
  while (true) {
    count = (await accessibleNodes(view, role, name, options)).length;
    if (count === expected) return;
    if (Date.now() >= deadline) {
      throw new Error(`Expected ${expected} ${role} named "${name}", found ${count}`);
    }
    await Bun.sleep(100);
  }
}

async function nodeText(view: Bun.WebView, backendNodeId: number): Promise<string> {
  const { nodeIds } = await view.cdp('DOM.pushNodesByBackendIdsToFrontend', {
    backendNodeIds: [backendNodeId],
  });
  const nodeId = nodeIds?.[0];
  if (!nodeId) throw new Error(`Could not resolve node ${backendNodeId} for CDP`);
  const { object } = await view.cdp('DOM.resolveNode', { nodeId });
  const { result } = await view.cdp('Runtime.callFunctionOn', {
    objectId: object.objectId,
    functionDeclaration: 'function() { return this.textContent ?? ""; }',
    returnByValue: true,
  });
  return normalizeText(typeof result.value === 'string' ? result.value : '');
}

/** Status regions are announced by content; their accessible name is usually empty. */
export async function statusTexts(view: Bun.WebView): Promise<string[]> {
  const texts: string[] = [];
  for (const role of ['status', 'alert']) {
    for (const node of await accessibleNodes(view, role, '', { exact: false })) {
      texts.push(await nodeText(view, node.backendDOMNodeId));
    }
  }
  return texts;
}

export async function fill(view: Bun.WebView, label: string, text: string): Promise<void> {
  let selector = '';
  for (const role of ['textbox', 'searchbox', 'combobox']) {
    try {
      selector = await byRole(view, role, label, {}, 2_000);
      break;
    } catch (error) {
      if (!isNoMatch(error)) throw error;
    }
  }
  if (!selector) throw new Error(`No textbox, searchbox or combobox named "${label}" appeared`);
  await view.click(selector);
  if (text === '') {
    const value = await view.evaluate(
      `document.querySelector(${JSON.stringify(selector)})?.value ?? ''`,
    ) as string;
    await view.press('End');
    for (let index = 0; index < value.length; index++) await view.press('Backspace');
  } else {
    await view.type(text);
  }
}

/** WebView.url only tracks loads; React Router history changes need location.href. */
export async function currentUrl(view: Bun.WebView): Promise<string> {
  return view.evaluate('location.href') as Promise<string>;
}

export async function waitForUrl(view: Bun.WebView, url: string, timeoutMs = defaultTimeout): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let seen = '';
  while ((seen = await currentUrl(view)) !== url) {
    if (Date.now() >= deadline) throw new Error(`Expected URL ${url}, got ${seen}`);
    await Bun.sleep(100);
  }
}

/** Dev worker prints `MAIL> {json}`; read the newest code for this address. */
export async function otpCode(email: string): Promise<string> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const proc = Bun.spawn(
      ['docker', 'compose', '-p', COMPOSE_PROJECT, 'logs', 'worker'],
      { stdout: 'pipe', stderr: 'ignore' },
    );
    const logs = await new Response(proc.stdout).text();
    const lines = logs.split('\n').filter((line) => line.includes('MAIL> ')).reverse();
    for (const line of lines) {
      let mail: { to?: unknown; text?: unknown };
      try {
        mail = JSON.parse(line.slice(line.indexOf('MAIL> ') + 6)) as typeof mail;
      } catch {
        continue;
      }
      if (mail.to !== email || typeof mail.text !== 'string') continue;
      const code = mail.text.match(/[0-9]{6}/)?.[0];
      if (code) return code;
    }
    await Bun.sleep(1_000);
  }
  throw new Error(`OTP mail for ${email} not found in ${COMPOSE_PROJECT} worker logs`);
}

export async function step<T>(view: Bun.WebView, name: string, fn: () => Promise<T>): Promise<T> {
  const prefix = `${name}-${++stepMarker}`;
  try {
    const result = await fn();
    try {
      mkdirSync(artifacts, { recursive: true });
      await Bun.write(`${artifacts}/${prefix}.png`, await view.screenshot());
      await Bun.write(`${artifacts}/${prefix}.html`, await view.evaluate('document.documentElement.outerHTML'));
    } catch (artifactError) {
      console.error(`Could not write e2e artifacts for ${prefix}:`, artifactError);
    }
    return result;
  } catch (error) {
    try {
      mkdirSync(artifacts, { recursive: true });
      await Bun.write(`${artifacts}/${prefix}-failure.png`, await view.screenshot());
      await Bun.write(`${artifacts}/${prefix}-failure.html`, await view.evaluate('document.documentElement.outerHTML'));
    } catch (artifactError) {
      console.error(`Could not write e2e artifacts for ${prefix}-failure:`, artifactError);
    }
    throw error;
  }
}

/**
 * The public OTP commands allow ten calls per minute per IP. A back-to-back
 * suite run can hit that limit, so retry 429s inside the page (init body is a
 * reusable string) instead of losing the UI flow. No Retry-After: poll 2s.
 */
const otpRetryScript = `(() => {
  if (window.__e2eOtpRetryInstalled) return;
  window.__e2eOtpRetryInstalled = true;
  const fetchPage = window.fetch.bind(window);
  const isOtp = (input) => {
    const url = typeof input === 'string' ? input : input?.url ?? String(input);
    return /\\/v1\\/commands\\/auth\\.otp_(request|verify)(?:\\?|$)/.test(url);
  };
  const waitMs = (header) => {
    if (!header) return null;
    if (/^\\d+$/.test(header.trim())) return Number(header.trim()) * 1000;
    const at = Date.parse(header);
    return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
  };
  window.fetch = async (input, init) => {
    const response = await fetchPage(input, init);
    if (!isOtp(input) || response.status !== 429) return response;
    const deadline = Date.now() + 70_000;
    let delay = waitMs(response.headers.get('Retry-After')) ?? 2_000;
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(delay, Math.max(0, deadline - Date.now()))));
      if (Date.now() >= deadline) return response;
      const retry = await fetchPage(input, init);
      if (retry.status !== 429 || Date.now() >= deadline) return retry;
      delay = 2_000;
    }
  };
})()`;

export async function login(view: Bun.WebView, email: string): Promise<void> {
  await step(view, 'login-email', async () => {
    await view.navigate(`${BASE}/login`);
    await view.evaluate(otpRetryScript);
    await fill(view, 'Correo electrónico', email);
    await expectAccessible(view, 'login email');
    await click(view, 'button', 'Enviar código');
  });

  const code = await otpCode(email);
  await step(view, 'login-code', async () => {
    await fill(view, 'Código de 6 dígitos', code);
    await expectAccessible(view, 'login code');
    await click(view, 'button', 'Entrar');
  });

  const newAccount = await byRole(view, 'textbox', 'Nombre de la inmobiliaria', {}, 2_000)
    .catch((error: unknown) => {
      if (!isNoMatch(error)) throw error;
      return null;
    });
  if (newAccount) {
    await step(view, 'login-account', async () => {
      await expectAccessible(view, 'login new account');
      await fill(view, 'Nombre de la inmobiliaria', 'E2E Inmobiliaria');
      await click(view, 'combobox', 'País');
      await click(view, 'option', 'México');
      await click(view, 'combobox', 'Zona horaria');
      await click(view, 'option', 'Ciudad de México');
      await click(view, 'button', 'Crear cuenta');
    });
  }

  await step(view, 'login-landed', async () => {
    await waitForUrl(view, `${BASE}/conversaciones`);
    await byRole(view, 'region', 'Lista de leads');
    await expectAccessible(view, 'inbox empty');
  });
}
