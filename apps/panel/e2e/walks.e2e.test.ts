/**
 * Walks de la importación CSV: recorridos reales de usuario (report-only).
 *
 * Son caminos de usuario, no pruebas unitarias: historial, asistente de mapeo,
 * gate de prueba, carga y detalle de archivo. Nunca corrigen `src/`; un FAIL es
 * el hallazgo, se documenta y se arregla aparte. Las aserciones son blandas
 * (`check`), así que un walk siempre termina: hay que leer los PASS/FAIL del log.
 *
 * Determinismo: `pnpm e2e` levanta su propio compose con Postgres limpio en cada
 * corrida (`down -v`), así que las cuentas fijas `e2e-walk1..7@ejemplo.test`
 * estables bastan. Contra un stack dev de vida larga las filas y las plantillas
 * colisionan: `E2E_WALK_TAG` sufija las cuentas y ahí el OTP se lee del log del
 * worker (`E2E_WORKER_LOG`); sin esa variable se lee del log del worker del
 * compose propio vía `otpCode`.
 */
import { test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  BASE,
  byRole,
  click,
  currentUrl,
  dbScalar,
  expectAccessible,
  fill,
  openView,
  otpCode,
  saveScreenshot,
  statusTexts,
  step,
  waitForRoleCount,
} from './lib';

/** Solo en modo stack dev: el worker corre fuera de docker y su log es un archivo. */
const WORKER_LOG = process.env.E2E_WORKER_LOG;
/** Sufijo opcional de cuenta para stacks dev de vida larga (filas y plantillas ya usadas). */
const TAG = process.env.E2E_WALK_TAG;
/** Un walk encadena varios ciclos de carga con esperas de 90 s; 60 s no alcanza. */
const WALK_TIMEOUT = 360_000;
const stamp = Date.now();
const RUN = String(stamp).slice(-7);
/** Cuentas fijas: la base se borra en cada corrida, así que no hace falta sellarlas. */
const CLEAN_EMAIL = (tag: string): string =>
  `e2e-walk${tag}${TAG ? `-${TAG}` : ''}@ejemplo.test`;

/** Aserciones blandas: cada una se anota pass/fail y el recorrido sigue. */
type Notes = { walk: string; lines: string[]; failed: number };

function check(notes: Notes, label: string, ok: boolean, detail = ''): void {
  const line = `${ok ? 'PASS' : 'FAIL'} ${notes.walk} · ${label}${detail ? ` (${detail})` : ''}`;
  notes.lines.push(line);
  if (!ok) notes.failed += 1;
  console.log(line);
}

/**
 * El worker dev imprime `MAIL> {json}`. Se parte del tamaño del log previo al
 * envío: el mismo correo se reutiliza entre corridas y el código viejo sigue ahí.
 */
async function otpFromWorkerLog(email: string, fromByte: number): Promise<string> {
  // El reintento de 429 dentro de la página puede tardar hasta 70 s: se espera más que eso.
  const deadline = Date.now() + 100_000;
  while (Date.now() < deadline) {
    const lines = readFileSync(WORKER_LOG as string, 'utf8')
      .slice(fromByte)
      .split('\n')
      .filter((line) => line.includes('MAIL> '))
      .reverse();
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
    await Bun.sleep(500);
  }
  throw new Error(`No hay OTP para ${email} en ${WORKER_LOG}`);
}

/**
 * Dos modos: con `E2E_WORKER_LOG` el worker es local y el mismo correo se reusa
 * entre corridas, así que solo vale el código escrito después de `fromByte`; en
 * el compose propio (`otpCode`) el log ya se filtra por destinatario.
 */
async function otpFor(email: string, fromByte: number): Promise<string> {
  return WORKER_LOG ? otpFromWorkerLog(email, fromByte) : otpCode(email);
}

async function bodyText(view: Bun.WebView): Promise<string> {
  return view.evaluate('document.body.innerText') as Promise<string>;
}

async function waitForText(view: Bun.WebView, text: string, timeoutMs = 20_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let body = '';
  while (Date.now() < deadline) {
    body = await bodyText(view);
    // innerText refleja el CSS uppercase de varios rótulos: comparar sin mayúsculas.
    if (body.toLowerCase().includes(text.toLowerCase())) return body;
    await Bun.sleep(200);
  }
  throw new Error(`No apareció "${text}" en ${timeoutMs}ms.\n--- body ---\n${body}`);
}

/** Login con OTP; crea la cuenta si el servidor la pide y espera a aterrizar en el panel. */
/**
 * Las corrutinas OTP públicas admiten diez peticiones por minuto y por IP; correr
 * el archivo dos veces seguidas agota la cuota. Igual que `lib.login`, se reintenta
 * el 429 dentro de la página (preparación del fixture, no una aserción rebajada).
 */
const otpRetryScript = `(() => {
  if (window.__e2eOtpRetryInstalled) return;
  window.__e2eOtpRetryInstalled = true;
  const rawFetch = window.fetch.bind(window);
  const isOtp = (input) => {
    const url = typeof input === 'string' ? input : input?.url ?? String(input);
    return /\\/v1\\/commands\\/auth\\.otp_(request|verify)(?:\\?|$)/.test(url);
  };
  window.fetch = async (input, init) => {
    const response = await rawFetch(input, init);
    if (!isOtp(input) || response.status !== 429) return response;
    const deadline = Date.now() + 70_000;
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      if (Date.now() >= deadline) return response;
      const retry = await rawFetch(input, init);
      if (retry.status !== 429) return retry;
    }
  };
})()`;

async function loginView(view: Bun.WebView, email: string): Promise<void> {
  const logMark = WORKER_LOG ? readFileSync(WORKER_LOG, 'utf8').length : 0;
  await step(view, 'login-email', async () => {
    await view.navigate(`${BASE}/login`);
    await view.evaluate(otpRetryScript);
    await fill(view, 'Correo electrónico', email);
    await clickEnabled(view, 'button', 'Enviar código');
    await byRole(view, 'textbox', 'Código de 6 dígitos', {}, 90_000);
  });
  const code = await otpFor(email, logMark);
  await step(view, 'login-code', async () => {
    await fill(view, 'Código de 6 dígitos', code);
    await clickEnabled(view, 'button', 'Entrar');
  });
  await byRole(view, 'textbox', 'Código de 6 dígitos', {}, 1_000).catch(() => null);
  const newAccount = await byRole(view, 'textbox', 'Nombre de la inmobiliaria', {}, 8_000).catch(
    () => null,
  );
  if (newAccount) {
    await step(view, 'login-account', async () => {
      await fill(view, 'Nombre de la inmobiliaria', 'E2E Inmobiliaria');
      await clickEnabled(view, 'combobox', 'País');
      await clickEnabled(view, 'option', 'México');
      await clickEnabled(view, 'combobox', 'Zona horaria');
      await clickEnabled(view, 'option', 'Ciudad de México');
      await clickEnabled(view, 'button', 'Crear cuenta');
    });
  }
  // El panel navega solo tras el OTP; navegar antes de que aterrice se pierde.
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const url = (await view.evaluate('location.href')) as string;
    if (url !== `${BASE}/login`) break;
    await Bun.sleep(200);
  }
  await Bun.sleep(500);
}

/** El SPA puede seguir pintando la vista anterior cuando `navigate` ya volvió. */
async function gotoImports(view: Bun.WebView): Promise<void> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await view.navigate(`${BASE}/importaciones`);
    try {
      await byRole(view, 'heading', 'Historial de importaciones', {}, 5_000);
      return;
    } catch (error) {
      lastError = error;
      console.log(
        `[gotoImports] attempt ${attempt + 1} failed at ${await view.evaluate('location.href')}\n${(await bodyText(view)).slice(0, 600)}`,
      );
      await Bun.sleep(1_000);
    }
  }
  throw lastError;
}

/** Errores de runtime de la pestaña: se acumulan en `window.__e2eErrors`. */
async function trapErrors(view: Bun.WebView): Promise<void> {
  await view.evaluate(`(() => {
    if (window.__e2eErrors) return true;
    window.__e2eErrors = [];
    window.addEventListener('error', (event) => window.__e2eErrors.push(String(event.message)));
    window.addEventListener('unhandledrejection', (event) => window.__e2eErrors.push(String(event.reason)));
    return true;
  })()`);
}

async function readErrors(view: Bun.WebView): Promise<string[]> {
  return (await view.evaluate('window.__e2eErrors ?? []')) as string[];
}

/**
 * El `<input type=file>` es nativo: Chrome lo expone como `button` con el nombre del
 * `Label`, pero `Accessibility.queryAXTree` no lo encuentra con filtro por nombre
 * (el nombre computado difiere), así que se busca por rol y se filtra en cliente.
 */
async function uploadCsv(view: Bun.WebView, fileName: string, csv: string): Promise<void> {
  const path = `/tmp/${fileName}`;
  await Bun.write(path, csv);
  const selector = await byRole(view, 'button', 'Archivo CSV', { exact: false });
  const { root } = await view.cdp('DOM.getDocument', {});
  const { nodeId } = await view.cdp('DOM.querySelector', { nodeId: root.nodeId, selector });
  if (!nodeId) throw new Error('No encontramos el input de archivo en el DOM');
  await view.cdp('DOM.setFileInputFiles', { nodeId, files: [path] });
}

/**
 * Bun.click espera a que el nodo sea accionable y agota su propio tiempo: un botón
 * deshabilitado (vista previa en vuelo, arranque bloqueado) se ve como un timeout
 * opaco. Este helper espera a que el control se habilite antes de pulsarlo.
 */
async function clickEnabled(
  view: Bun.WebView,
  role: string,
  name: string,
  options: { exact?: boolean; ignoreCase?: boolean } = {},
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const selector = await byRole(view, role, name, options, 5_000);
    const disabled = (await view.evaluate(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)});
        return !el || el.disabled === true || el.getAttribute('aria-disabled') === 'true'; })()`,
    )) as boolean;
    if (!disabled) {
      // La página de mapeo es larga: Bun.click no desplaza, y un control fuera del
      // viewport nunca es accionable. Se centra antes de pulsar.
      await view.evaluate(
        `document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'center' })`,
      );
      await Bun.sleep(80);
      try {
        await view.click(selector);
        return;
      } catch (error) {
        const state = (await view.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return 'missing';
          const box = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return JSON.stringify({ tag: el.tagName, text: el.textContent?.slice(0, 40), box: [Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)], visibility: style.visibility, display: style.display, pointerEvents: style.pointerEvents }); })()`)) as string;
        console.log(`[clickEnabled] ${role} "${name}" click failed: ${(error as Error).message} state=${state}`);
        throw error;
      }
    }
    await Bun.sleep(250);
  }
  throw new Error(`"${name}" never became enabled within ${timeoutMs}ms`);
}

async function fileId(name: string): Promise<string> {
  return dbScalar(`select id from csv_files where name = '${name}' order by created_at desc limit 1`);
}

/**
 * Los datos llevan el sello de la corrida: `csv_file.upload` deduplica por
 * (cuenta, contenido de fila) con `onConflictDoNothing`, así que reimportar las
 * mismas filas deja el archivo en "Cargada 0 de 0" sin avisar.
 */
const LEADS_HEADER = 'Nombre;Teléfono;Correo';
const LEADS = [
  ['Ana Gómez Ruiz', `+3460011${RUN}`, `ana.gomez.${RUN}@example.com`],
  ['Luis Pérez Mora', `+3460022${RUN}`, `luis.perez.${RUN}@example.com`],
  ['Marta Sanz Gil', `+3460033${RUN}`, `marta.sanz.${RUN}@example.com`],
  ['Jorge Ruiz Nadal', `+3460044${RUN}`, `jorge.ruiz.${RUN}@example.com`],
  ['Elena Vidal Cruz', `+3460055${RUN}`, `elena.vidal.${RUN}@example.com`],
];

function leadsCsv(rows: string[][]): string {
  return [LEADS_HEADER, ...rows.map((row) => row.join(';'))].join('\n');
}

// ---------------------------------------------------------------------------
// Walk 1 — historial, plantillas, rechazo de archivo vacío
// ---------------------------------------------------------------------------
test('walk 1: historial de importaciones y descarga de plantillas', async () => {
  const notes: Notes = { walk: 'walk1', lines: [], failed: 0 };
  const view = openView();
  try {
    await loginView(view, CLEAN_EMAIL('1'));
    await trapErrors(view);

    await step(view, 'walk1-historial', async () => {
      await gotoImports(view);
      const body = await bodyText(view);
      check(notes, 'history region renders', body.includes('Historial'), 'heading "Historial de importaciones"');
      let emptyOrTable = false;
      for (let attempt = 0; attempt < 50 && !emptyOrTable; attempt += 1) {
        const text = await bodyText(view);
        const rows = (await view.evaluate('document.querySelectorAll("table tbody tr").length')) as number;
        emptyOrTable = text.includes('Todavía no has importado ningún archivo') || rows > 0;
        if (!emptyOrTable) await Bun.sleep(200);
      }
      check(notes, 'empty state or file table present', emptyOrTable);
      await byRole(view, 'button', 'Nueva importación');
      check(notes, '"Nueva importación" button present', true);
      const templateOnLanding = (await bodyText(view)).includes('Descargar plantilla');
      check(
        notes,
        'template downloads on the landing (plan says landing)',
        templateOnLanding,
        'plan § Walk 1 expects both downloads on /importaciones; they live in wizard step 1',
      );
      await saveScreenshot(view, 'walk1-historial');
    });

    await step(view, 'walk1-wizard-templates', async () => {
      await clickEnabled(view, 'button', 'Nueva importación');
      await byRole(view, 'button', 'Descargar plantilla leads');
      await byRole(view, 'button', 'Descargar plantilla propiedades');
      check(notes, 'both template download buttons present in wizard step 1', true);
      await clickEnabled(view, 'button', 'Descargar plantilla leads');
      await Bun.sleep(500);
      // La página sigue viva: el paso de subida conserva sus controles.
      const stillThere = await byRole(view, 'button', 'Archivo CSV', { exact: false })
        .then(() => true)
        .catch(() => false);
      check(notes, 'page stays interactive after template download', stillThere);
      const alerts = await statusTexts(view);
      check(notes, 'template download raises no alert', alerts.length === 0, alerts.join(' | '));
      await saveScreenshot(view, 'walk1-wizard');
    });

    await step(view, 'walk1-empty-file', async () => {
      await uploadCsv(view, `walk1-vacio-${stamp}.csv`, '');
      const body = await waitForText(view, 'No encontramos la fila de encabezados del CSV.', 10_000)
        .catch(() => null);
      check(notes, 'empty file rejected with a message', body !== null);
      const stillOnUpload = (await bodyText(view)).includes('1. Sube tu archivo');
      check(notes, 'wizard stays on upload step after rejection', stillOnUpload);
      await saveScreenshot(view, 'walk1-empty-file');
    });

    await step(view, 'walk1-narrow', async () => {
      await view.cdp('Emulation.setDeviceMetricsOverride', {
        width: 800,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await Bun.sleep(500);
      await saveScreenshot(view, 'walk1-narrow-800x900');
      const metrics = (await view.evaluate(`(() => {
        const doc = document.documentElement;
        const widest = [...document.querySelectorAll('body *')]
          .map((el) => ({ el, right: el.getBoundingClientRect().right }))
          .sort((a, b) => b.right - a.right)[0];
        return {
          scrollWidth: doc.scrollWidth,
          clientWidth: doc.clientWidth,
          widest: widest ? \`\${widest.el.tagName.toLowerCase()}#\${widest.el.id}.\${String(widest.el.className).slice(0, 80)} right=\${Math.round(widest.right)}\` : '',
        };
      })()`)) as { scrollWidth: number; clientWidth: number; widest: string };
      const overflow = metrics.scrollWidth > metrics.clientWidth;
      check(
        notes,
        'no horizontal overflow at 800×900',
        !overflow,
        `scrollWidth=${metrics.scrollWidth} clientWidth=${metrics.clientWidth} widest=${metrics.widest}`,
      );
      await view.cdp('Emulation.clearDeviceMetricsOverride', {});
    });

    const errors = await readErrors(view);
    check(notes, 'no uncaught runtime errors', errors.length === 0, errors.join(' | '));
  } finally {
    view.close();
    console.log(`\n[walk1] ${notes.lines.filter((l) => l.startsWith('PASS')).length} pass · ${notes.failed} fail`);
  }
}, WALK_TIMEOUT);

// ---------------------------------------------------------------------------
// Walk 2 — camino feliz con CSV separado por `;`
// ---------------------------------------------------------------------------
test('walk 2: carga completa de un CSV de 5 leads separado por punto y coma', async () => {
  const notes: Notes = { walk: 'walk2', lines: [], failed: 0 };
  const view = openView();
  const fileName = `walk2-leads-${stamp}.csv`;
  const csv = leadsCsv(LEADS);
  try {
    await loginView(view, CLEAN_EMAIL('2'));
    await trapErrors(view);
    let id = '';

    await step(view, 'walk2-upload', async () => {
      await gotoImports(view);
      await clickEnabled(view, 'button', 'Nueva importación');
      await uploadCsv(view, fileName, csv);
      const body = await waitForText(view, 'Mapeo de columnas', 20_000);
      check(notes, 'upload lands on mapping step', body.includes('2. Mapeo de columnas'));
      check(notes, 'semicolon file shows 3 columns', /3 columnas/.test(body));
      check(notes, 'auto-map: 3 mapped fields', body.includes('3 campos mapeados'), body.match(/\d+ campos? mapeados?[^.]*/)?.[0] ?? '');
      check(notes, 'auto-map: 0 unmapped columns', body.includes('0 columnas sin mapear'));
      await saveScreenshot(view, 'walk2-mapping');
    });

    await step(view, 'walk2-mapping-folded', async () => {
      const folded = await byRole(view, 'list', 'Campos de destino', {}, 1_500)
        .then(() => false)
        .catch(() => true);
      check(notes, 'mapping starts folded', folded);
      await clickEnabled(view, 'button', 'Ajustar mapeo');
      await byRole(view, 'list', 'Campos de destino');
      for (const column of ['Nombre', 'Teléfono', 'Correo']) {
        const found = await byRole(view, 'list', `Columnas de origen de ${column}`, {}, 5_000)
          .then(() => true)
          .catch(() => false);
        check(notes, `${column} row preselected with its column chip`, found);
      }
      await saveScreenshot(view, 'walk2-mapping-open');
    });

    await step(view, 'walk2-preview', async () => {
      await clickEnabled(view, 'button', 'Continuar');
      const body = await waitForText(view, 'Vista previa', 15_000);
      await waitForText(view, 'filas en el archivo', 15_000);
      check(notes, 'preview lists 5 file rows', (await bodyText(view)).includes('5 filas en el archivo'));
      const before = await bodyText(view);
      await clickEnabled(view, 'button', 'Barajar');
      await Bun.sleep(1_200);
      await waitForText(view, 'filas en el archivo', 15_000);
      const after = await bodyText(view);
      check(notes, 'Barajar reshuffles the sample', before !== after, before === after ? 'identical text' : 'text changed');
      await clickEnabled(view, 'button', 'Desplazar');
      await Bun.sleep(1_200);
      const shifted = await waitForText(view, 'filas en el archivo', 15_000);
      check(notes, 'Desplazar keeps a valid preview', shifted.length > 0);
      check(notes, 'preview shows no transform errors', !shifted.includes('con errores'), '');
      await saveScreenshot(view, 'walk2-preview');

      // Botón atrás del asistente.
      await clickEnabled(view, 'button', 'Volver');
      const back = await waitForText(view, 'Mapeo de columnas', 10_000);
      check(notes, 'Volver returns to mapping step', back.includes('2. Mapeo de columnas'));
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Vista previa', 15_000);
    });

    await step(view, 'walk2-test', async () => {
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Prueba la importación', 10_000);
      await clickEnabled(view, 'button', 'Probar importación');
      const body = await waitForText(view, 'Prueba superada', 30_000);
      check(notes, 'test passes', body.includes('Prueba superada'));
      await saveScreenshot(view, 'walk2-test');
    });

    await step(view, 'walk2-confirm-load', async () => {
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Confirma la carga', 10_000);
      await clickEnabled(view, 'button', 'Cargar archivo');
      await waitForText(view, 'Cargando filas', 15_000);
      await saveScreenshot(view, 'walk2-progress');
      const body = await waitForText(view, 'Resultado de la carga', 90_000);
      check(notes, 'async load settles on results', body.includes('Resultado de la carga'));
      check(notes, 'results show 5 loaded rows', body.includes('5 cargadas de 5'), body.match(/\d+ cargadas? de \d+/)?.[0] ?? '');
      check(notes, 'results keep the test summary', body.includes('Prueba:'), '');
      await saveScreenshot(view, 'walk2-results');
    });

    await step(view, 'walk2-db', async () => {
      id = await fileId(fileName);
      const row = await dbScalar(`select status, loaded_count, failed_count, row_count from csv_files where id = '${id}'`);
      check(notes, 'csv_files status=loaded', row.startsWith('loaded'), row);
      const loaded = await dbScalar(
        `select count(*) from inbound_records where csv_file_id = '${id}' and load_state = 'loaded'`,
      );
      const total = await dbScalar(`select count(*) from inbound_records where csv_file_id = '${id}'`);
      check(notes, 'inbound_records loaded delta = 5', loaded === '5', `loaded=${loaded} total=${total}`);
    });

    await step(view, 'walk2-history', async () => {
      await clickEnabled(view, 'button', 'Volver al historial');
      const body = await waitForText(view, 'Historial de importaciones', 15_000);
      await Bun.sleep(800);
      const listed = await bodyText(view);
      check(notes, 'history lists the new file', listed.includes(fileName));
      check(notes, 'history shows the "Cargada" chip', listed.toLowerCase().includes('cargada'), '');
      await saveScreenshot(view, 'walk2-history');
    });

    await step(view, 'walk2-proven-template', async () => {
      await view.navigate(`${BASE}/importaciones`);
      await clickEnabled(view, 'button', 'Nueva importación');
      const again = `walk2-proven-${RUN}.csv`;
      await uploadCsv(
        view,
        again,
        leadsCsv([['Proven Uno ' + RUN, `+3460077${RUN}`, `proven1.${RUN}@example.com`]]),
      );
      const body = await waitForText(view, 'Mapeo de columnas', 20_000);
      check(
        notes,
        're-upload with the same headers reuses the proven template',
        body.includes('Plantilla probada aplicada'),
        body.includes('Plantilla probada aplicada') ? 'banner shown, mapping skipped' : 'mapping UI shown',
      );
      await saveScreenshot(view, 'walk2-proven-template');
    });

    const errors = await readErrors(view);
    check(notes, 'no uncaught runtime errors', errors.length === 0, errors.join(' | '));
  } finally {
    view.close();
    console.log(`\n[walk2] ${notes.lines.filter((l) => l.startsWith('PASS')).length} pass · ${notes.failed} fail`);
  }
}, WALK_TIMEOUT);

// ---------------------------------------------------------------------------
// Walk 3 — el gate bloquea una cadena inválida y se abre al quitarla
// ---------------------------------------------------------------------------
test('walk 3: la prueba bloquea una transformación inválida en el teléfono', async () => {
  const notes: Notes = { walk: 'walk3', lines: [], failed: 0 };
  const view = openView();
  const fileName = `walk3-gate-${stamp}.csv`;
  const csv = leadsCsv(LEADS.slice(0, 2));
  try {
    await loginView(view, CLEAN_EMAIL('3'));
    await trapErrors(view);

    await step(view, 'walk3-upload', async () => {
      await gotoImports(view);
      await clickEnabled(view, 'button', 'Nueva importación');
      await uploadCsv(view, fileName, csv);
      await waitForText(view, 'Mapeo de columnas', 20_000);
      check(notes, 'upload lands on mapping step', true);
    });

    await step(view, 'walk3-add-parse-bool', async () => {
      await clickEnabled(view, 'button', 'Ajustar mapeo');
      await byRole(view, 'list', 'Campos de destino');
      await clickEnabled(view, 'combobox', 'Agregar transformación a csv-target-contacts-phone');
      await clickEnabled(view, 'option', 'Sí o no');
      await waitForText(view, 'Quitar transformación', 10_000).catch(() => null);
      const body = await bodyText(view);
      check(notes, 'parse_bool transform added to the phone field', body.includes('Quitar transformación') || body.includes('SÍ O NO'), body.includes('Sí o no') ? 'label visible' : '');
      await saveScreenshot(view, 'walk3-transform-added');
    });

    await step(view, 'walk3-test-blocked', async () => {
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Vista previa', 15_000);
      await waitForText(view, 'filas en el archivo', 15_000);
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Prueba la importación', 10_000);
      await clickEnabled(view, 'button', 'Probar importación');
      const body = await waitForText(view, 'La prueba encontró', 30_000);
      check(notes, 'test reports error rows', /La prueba encontró \d+ filas? con errores/.test(body), body.match(/La prueba encontró[^.]*/)?.[0] ?? '');
      check(notes, 'error table lists the failing rows', body.includes('Filas con errores en la prueba') || body.includes('Errores'));
      await saveScreenshot(view, 'walk3-test-failed');

      // El botón Continuar debe estar bloqueado: al pulsarlo seguimos en el paso de prueba.
      const moved = await clickEnabled(view, 'button', 'Continuar')
        .then(async () => {
          await Bun.sleep(700);
          return (await bodyText(view)).includes('Confirma la carga');
        })
        .catch(() => false);
      check(notes, 'confirm step blocked while the test fails', !moved);
    });

    await step(view, 'walk3-remove-transform', async () => {
      await clickEnabled(view, 'button', 'Ajustar mapeo');
      await waitForText(view, 'Mapeo de columnas', 10_000);
      await byRole(view, 'list', 'Campos de destino');
      await clickEnabled(view, 'button', 'Quitar transformación Sí o no');
      await Bun.sleep(500);
      const body = await bodyText(view);
      check(notes, 'transform removed from the phone field', !body.includes('Quitar transformación'), '');
      await saveScreenshot(view, 'walk3-transform-removed');
    });

    await step(view, 'walk3-retest-and-load', async () => {
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Vista previa', 15_000);
      await waitForText(view, 'filas en el archivo', 15_000);
      await Bun.sleep(800);
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Prueba la importación', 10_000);
      await clickEnabled(view, 'button', 'Probar importación');
      await waitForText(view, 'Prueba superada', 30_000);
      check(notes, 'retest passes after removing the transform', true);
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Confirma la carga', 10_000);
      await clickEnabled(view, 'button', 'Cargar archivo');
      const body = await waitForText(view, 'Resultado de la carga', 90_000);
      check(notes, 'load runs and settles', body.includes('Resultado de la carga'));
      check(notes, 'results show 2 loaded rows', body.includes('2 cargadas de 2'), body.match(/\d+ cargadas? de \d+/)?.[0] ?? '');
      check(notes, 'results show the stored test verdict', body.includes('Prueba:'), '');
      await saveScreenshot(view, 'walk3-results');
    });

    await step(view, 'walk3-db', async () => {
      const id = await fileId(fileName);
      const row = await dbScalar(`select status, loaded_count, failed_count, test_state from csv_files where id = '${id}'`);
      check(notes, 'csv_files status=loaded', row.startsWith('loaded'), row);
      check(notes, 'test_state recorded as passed', row.includes('passed'), row);
    });

    const errors = await readErrors(view);
    check(notes, 'no uncaught runtime errors', errors.length === 0, errors.join(' | '));
  } finally {
    view.close();
    console.log(`\n[walk3] ${notes.lines.filter((l) => l.startsWith('PASS')).length} pass · ${notes.failed} fail`);
  }
}, WALK_TIMEOUT);

// ---------------------------------------------------------------------------
// Walk 4 — carga parcial, reintento y detalle del archivo
// ---------------------------------------------------------------------------
test('walk 4: fila sin contacto deja el archivo parcial y se puede reintentar', async () => {
  const notes: Notes = { walk: 'walk4', lines: [], failed: 0 };
  const view = openView();
  const fileName = `walk4-parcial-${stamp}.csv`;
  const csv = leadsCsv([...LEADS.slice(0, 4), [`Sin Contacto ${RUN}`, '', '']]);
  try {
    await loginView(view, CLEAN_EMAIL('4'));
    await trapErrors(view);

    await step(view, 'walk4-upload', async () => {
      await gotoImports(view);
      await clickEnabled(view, 'button', 'Nueva importación');
      await uploadCsv(view, fileName, csv);
      await waitForText(view, 'Mapeo de columnas', 20_000);
      check(notes, 'upload lands on mapping step', true);
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Vista previa', 15_000);
      await waitForText(view, '5 filas en el archivo', 15_000);
      check(notes, 'preview shows 5 rows', true);
    });

    await step(view, 'walk4-test-and-load', async () => {
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Prueba la importación', 10_000);
      await clickEnabled(view, 'button', 'Probar importación');
      const body = await waitForText(view, 'Prueba superada', 30_000);
      check(notes, 'mapping-level test passes with an incomplete row', body.includes('Prueba superada'));
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Confirma la carga', 10_000);
      await clickEnabled(view, 'button', 'Cargar archivo');
      const results = await waitForText(view, 'Resultado de la carga', 90_000);
      check(notes, 'load settles on results', results.includes('Resultado de la carga'));
      const rows = await bodyText(view);
      check(notes, 'results show a partial file', rows.toLowerCase().includes('parcial'), rows.match(/·\s*\w+\s*Filas cargadas/)?.[0] ?? '');
      check(notes, '4 loaded + 1 failed', rows.includes('4 cargadas · 1 fallida'), rows.match(/\d+ cargadas?[^\n]*/)?.[0] ?? '');
      check(notes, 'per-entry rows table present', rows.includes('Filas del archivo'));
      const failedRow = /\n5\s+Fallida\s+([^\n]+)/i.exec(rows)?.[1] ?? '';
      check(notes, 'failing row shows its load_errors', failedRow.length > 0, `row 5 error text: ${failedRow.trim() || '(empty)'}`);
      await saveScreenshot(view, 'walk4-results');
    });

    await step(view, 'walk4-retry', async () => {
      const retry = await byRole(view, 'button', 'Reintentar fallidas', {}, 10_000)
        .then(() => true)
        .catch(() => false);
      check(notes, '"Reintentar fallidas" is available', retry);
      if (retry) {
        await clickEnabled(view, 'button', 'Reintentar fallidas');
        const body = await waitForText(view, 'Resultado de la carga', 90_000);
        check(notes, 'retry returns to results', body.includes('Resultado de la carga'));
        check(notes, 'retry leaves the same row failing', body.includes('1 fallida'), body.match(/\d+ cargadas?[^\n]*/)?.[0] ?? '');
        await saveScreenshot(view, 'walk4-after-retry');
      }
    });

    await step(view, 'walk4-history-and-detail', async () => {
      await clickEnabled(view, 'button', 'Volver al historial');
      const body = await waitForText(view, 'Historial de importaciones', 15_000);
      await Bun.sleep(800);
      const listed = await bodyText(view);
      check(notes, 'history lists the file', listed.includes(fileName));
      check(notes, 'history shows the "Parcial" chip', listed.toLowerCase().includes('parcial'));
      await saveScreenshot(view, 'walk4-history');

      await clickEnabled(view, 'button', fileName);
      const detail = await waitForText(view, 'Detalle del archivo', 15_000);
      check(notes, 'file detail opens from history', detail.includes('Detalle del archivo'));
      check(notes, 'detail shows counts and retry', detail.includes('Fallidas al cargar') && detail.includes('Reintentar fallidas'), '');
      check(notes, '"Corregir mapeo" offered in detail', detail.includes('Corregir mapeo'), '');
      await saveScreenshot(view, 'walk4-detail');
    });

    await step(view, 'walk4-db', async () => {
      const id = await fileId(fileName);
      const row = await dbScalar(`select status, loaded_count, failed_count, row_count from csv_files where id = '${id}'`);
      check(notes, 'csv_files status=partial', row.startsWith('partial'), row);
      const failed = await dbScalar(
        `select count(*) from inbound_records where csv_file_id = '${id}' and load_state = 'failed'`,
      );
      check(notes, 'exactly 1 failed row', failed === '1', `failed=${failed}`);
      const errors = await dbScalar(
        `select count(*) from inbound_records where csv_file_id = '${id}' and load_errors is not null and jsonb_array_length(load_errors) > 0`,
      );
      check(notes, 'failed row carries load_errors', errors === '1', `rows with errors=${errors}`);
    });

    const errors = await readErrors(view);
    check(notes, 'no uncaught runtime errors', errors.length === 0, errors.join(' | '));
  } finally {
    view.close();
    console.log(`\n[walk4] ${notes.lines.filter((l) => l.startsWith('PASS')).length} pass · ${notes.failed} fail`);
  }
}, WALK_TIMEOUT);

// ---------------------------------------------------------------------------
// Walk 5 — ronda 2: deduplicado visible, textos veraces, plantillas en el
// historial, mensaje de carga en español y top bar a 800px
// ---------------------------------------------------------------------------
test('walk 5: re-carga duplicada, copys de prueba, plantillas en historial y 800px', async () => {
  const notes: Notes = { walk: 'walk5', lines: [], failed: 0 };
  const view = openView();
  const fileName = `walk5-leads-${stamp}.csv`;
  const dupName = `walk5-duplicado-${stamp}.csv`;
  const partialName = `walk5-parcial-${stamp}.csv`;
  const csv = leadsCsv(LEADS);
  try {
    await loginView(view, CLEAN_EMAIL('5'));
    await trapErrors(view);

    await step(view, 'walk5-first-load', async () => {
      await gotoImports(view);
      // Plantillas descargables desde el historial, no solo dentro del asistente.
      const body = await bodyText(view);
      check(notes, 'landing offers both template downloads', body.includes('Descargar plantilla leads') && body.includes('Descargar plantilla propiedades'), '');
      await clickEnabled(view, 'button', 'Descargar plantilla leads');
      const still = await bodyText(view);
      check(notes, 'template click keeps the page interactive', still.includes('Historial de importaciones'));
      await saveScreenshot(view, 'walk5-landing');

      await clickEnabled(view, 'button', 'Nueva importación');
      await uploadCsv(view, fileName, csv);
      await waitForText(view, 'Mapeo de columnas', 20_000);
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Vista previa', 15_000);
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Prueba la importación', 10_000);
      await clickEnabled(view, 'button', 'Probar importación');
      const pass = await waitForText(view, 'Prueba superada', 30_000);
      check(notes, 'pass copy scopes to mapping errors', pass.includes('sin errores de mapeo'), pass.match(/Prueba superada[^.]*/)?.[0] ?? pass.slice(0, 160));
      check(notes, 'pass copy hints at load-only failures', /tel[eé]fono|correo/.test(pass), pass.match(/Prueba superada[^.]*/)?.[0] ?? '');
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Confirma la carga', 10_000);
      await clickEnabled(view, 'button', 'Cargar archivo');
      const results = await waitForText(view, 'Resultado de la carga', 90_000);
      check(notes, 'first load settles 5 cargadas', results.includes('5 cargadas'), results.match(/\d+ cargadas?[^\n]*/)?.[0] ?? '');
      await saveScreenshot(view, 'walk5-first-results');
    });

    await step(view, 'walk5-duplicate-upload', async () => {
      await clickEnabled(view, 'button', 'Volver al historial');
      await waitForText(view, 'Historial de importaciones', 15_000);
      await clickEnabled(view, 'button', 'Nueva importación');
      await uploadCsv(view, dupName, csv);
      const body = await waitForText(view, 'Nada por importar', 20_000);
      const text = await bodyText(view);
      check(notes, 'duplicate re-upload lands on the nothing-to-import state', body.includes('Nada por importar'), text.slice(0, 200));
      check(notes, 'omitted-rows message shows the count', /5 filas ya estaban importadas|5 de 5 filas ya estaban/.test(text), text.match(/[^\n]*ya estaban importadas[^\n]*/)?.[0] ?? '(no message)');
      check(notes, 'no bogus column error on a duplicate file', !text.includes('no están en el archivo'));
      await saveScreenshot(view, 'walk5-duplicate');
    });

    await step(view, 'walk5-duplicate-db', async () => {
      const id = await fileId(dupName);
      const row = await dbScalar(`select status, row_count, duplicate_count, loaded_count from csv_files where id = '${id}'`);
      check(notes, 'duplicate file row_count=0', row.startsWith('loaded|0|'), row);
      check(notes, 'duplicate_count=5 recorded', row.includes('|5|'), row);
    });

    await step(view, 'walk5-spanish-load-error', async () => {
      // Desde el estado "Nada por importar" el botón es "Importar otro archivo".
      await clickEnabled(view, 'button', 'Importar otro archivo');
      await uploadCsv(view, partialName, leadsCsv([LEADS[0], [`Sin Contacto ${RUN}`, '', '']]));
      await waitForText(view, 'Mapeo de columnas', 20_000);
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Vista previa', 15_000);
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Prueba la importación', 10_000);
      await clickEnabled(view, 'button', 'Probar importación');
      await waitForText(view, 'Prueba superada', 30_000);
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Confirma la carga', 10_000);
      await clickEnabled(view, 'button', 'Cargar archivo');
      const results = await waitForText(view, 'Resultado de la carga', 90_000);
      const text = await bodyText(view);
      check(notes, 'partial load shows 1 fallida', results.includes('1 fallida'), results.match(/\d+ cargadas?[^\n]*/)?.[0] ?? '');
      check(notes, 'load error is Spanish, not engine English', text.includes('sin teléfono ni correo') && !text.includes('no phone or email'), text.match(/[^\n]*(sin teléfono ni correo|no phone or email)[^\n]*/)?.[0] ?? '(error text not found)');
      await saveScreenshot(view, 'walk5-spanish-error');
    });

    await step(view, 'walk5-narrow-800', async () => {
      const narrow = new Bun.WebView({ width: 800, height: 900 });
      try {
        await loginView(narrow, CLEAN_EMAIL('5'));
        await gotoImports(narrow);
        const probe = (await narrow.evaluate(
          '({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })',
        )) as { sw: number; cw: number };
        check(notes, 'no horizontal overflow at 800px (imports)', probe.sw <= probe.cw + 2, `scrollWidth=${probe.sw} clientWidth=${probe.cw}`);
        await narrow.navigate(`${BASE}/conversaciones`);
        await Bun.sleep(1_500);
        const probe2 = (await narrow.evaluate(
          '({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })',
        )) as { sw: number; cw: number };
        check(notes, 'no horizontal overflow at 800px (conversaciones)', probe2.sw <= probe2.cw + 2, `scrollWidth=${probe2.sw} clientWidth=${probe2.cw}`);
        await saveScreenshot(narrow, 'walk5-narrow-800');
      } finally {
        narrow.close();
      }
    });

    const errors = await readErrors(view);
    check(notes, 'no uncaught runtime errors', errors.length === 0, errors.join(' | '));
  } finally {
    view.close();
    console.log(`\n[walk5] ${notes.lines.filter((l) => l.startsWith('PASS')).length} pass · ${notes.failed} fail`);
  }
}, WALK_TIMEOUT);

// ---------------------------------------------------------------------------
// Walk 6 — ronda 4: duplicados con estrategia, campos requeridos, columnas
// sin mapear plegadas y no guardadas
// ---------------------------------------------------------------------------
test('walk 6: estrategia de duplicados, requeridos y columnas sin mapear plegadas', async () => {
  const notes: Notes = { walk: 'walk6', lines: [], failed: 0 };
  const view = openView();
  const baseName = `walk6-base-${stamp}.csv`;
  const againName = `walk6-dupes-${stamp}.csv`;
  const reqName = `walk6-requeridos-${stamp}.csv`;
  const extraName = `walk6-sinmapear-${stamp}.csv`;
  const phone = `+3460066${RUN}`;
  try {
    await loginView(view, CLEAN_EMAIL('6'));
    await trapErrors(view);

    // Carga base: 2 leads que el segundo archivo repetirá.
    await step(view, 'walk6-base', async () => {
      await gotoImports(view);
      await clickEnabled(view, 'button', 'Nueva importación');
      await uploadCsv(view, baseName, leadsCsv([
        [`Pilar Nt ${RUN}`, phone, `pilar.${RUN}@example.com`],
        [`Rosa Nt ${RUN}`, `+3460077${RUN}`, `rosa.${RUN}@example.com`],
      ]));
      await waitForText(view, 'Mapeo de columnas', 20_000);
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Vista previa', 15_000);
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Prueba la importación', 10_000);
      await clickEnabled(view, 'button', 'Probar importación');
      await waitForText(view, 'Prueba superada', 30_000);
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Confirma la carga', 10_000);
      await clickEnabled(view, 'button', 'Cargar archivo');
      const results = await waitForText(view, 'Resultado de la carga', 90_000);
      check(notes, 'base load settles 2 cargadas', results.includes('2 cargadas'), results.match(/\d+ cargadas?[^\n]*/)?.[0] ?? '');
    });

    await step(view, 'walk6-dup-notice-and-strategy', async () => {
      await clickEnabled(view, 'button', 'Volver al historial');
      await waitForText(view, 'Historial de importaciones', 15_000);
      await clickEnabled(view, 'button', 'Nueva importación');
      await uploadCsv(view, againName, leadsCsv([
        [`Pilar Act ${RUN}`, phone, `pilar.${RUN}@example.com`],
        [`Rosa Act ${RUN}`, `+3460077${RUN}`, `rosa.${RUN}@example.com`],
        [`Nuria Nueva ${RUN}`, `+3460088${RUN}`, `nuria.${RUN}@example.com`],
      ]));
      await waitForText(view, 'Mapeo de columnas', 20_000);
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Vista previa', 15_000);
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Prueba la importación', 10_000);
      await clickEnabled(view, 'button', 'Probar importación');
      const dup = await waitForText(view, 'coinciden con leads ya cargados', 30_000);
      const text = await bodyText(view);
      check(notes, 'existing-lead collisions detected', dup.includes('2'), text.match(/[^\n]*coinciden con leads[^\n]*/)?.[0] ?? '');
      const strategy = await byRole(view, 'combobox', 'Al cargar duplicados', {}, 10_000)
        .then(() => true)
        .catch(() => false);
      check(notes, '"Al cargar duplicados" selector shown', strategy);
      if (strategy) {
        await click(view, 'combobox', 'Al cargar duplicados');
        const opts = await bodyText(view);
        check(notes, 'three strategies offered', opts.includes('Unir') && opts.includes('Completar blancos') && opts.includes('Sobrescribir'), '');
        await click(view, 'option', 'Completar blancos');
      }
      // La prueba no falla por duplicados: sigue a confirmación.
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Confirma la carga', 10_000);
      check(notes, 'duplicates do not block the gate', true);
      await saveScreenshot(view, 'walk6-dup-strategy');
      // No cargamos: este archivo es solo para ver el selector.
    });

    await step(view, 'walk6-required-hint', async () => {
      await gotoImports(view);
      await waitForText(view, 'Historial de importaciones', 15_000);
      await clickEnabled(view, 'button', 'Nueva importación');
      await uploadCsv(view, reqName, ['Nombre', `Solo Nombre ${RUN}`].join('\n'));
      const map = await waitForText(view, 'Mapeo de columnas', 20_000);
      await Bun.sleep(500);
      const text = await bodyText(view);
      check(notes, 'required-group warning visible on mapping step', /Se necesita tel[eé]fono o correo/.test(text), map.match(/[^\n]*requerid[^\n]*/)?.[0] ?? '');
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Vista previa', 15_000);
      await clickEnabled(view, 'button', 'Continuar');
      await waitForText(view, 'Prueba la importación', 10_000);
      await clickEnabled(view, 'button', 'Probar importación');
      const failed = await waitForText(view, 'Mapeo incompleto', 30_000);
      check(notes, 'test rows carry "Mapeo incompleto" errors', failed.includes('Se necesita tel'), '');
      await saveScreenshot(view, 'walk6-required');
    });

    await step(view, 'walk6-unmapped-folded', async () => {
      await gotoImports(view);
      await waitForText(view, 'Historial de importaciones', 15_000);
      await clickEnabled(view, 'button', 'Nueva importación');
      await uploadCsv(view, extraName, leadsCsv([LEADS[0], LEADS[1]]).replace(
        'Nombre;Teléfono;Correo',
        'Nombre;Teléfono;Correo;Notas internas;Canal origen',
      ).split('\n').map((l) => `${l};extra-1;extra-2`).join('\n'));
      const map = await waitForText(view, 'Mapeo de columnas', 20_000);
      await Bun.sleep(500);
      const text = await bodyText(view);
      check(notes, 'unmapped count shown as not saved', /4 columnas sin mapear \(no se guardan\)/.test(text), text.match(/[^\n]*sin mapear[^\n]*/)?.[0] ?? '');
      const folded = text.includes('Ver columnas');
      check(notes, 'unmapped names folded behind details', folded);
      if (folded) {
        check(notes, 'names hidden until expanded', !text.includes('Notas internas'), '');
      }
      await saveScreenshot(view, 'walk6-unmapped-folded');
    });

    const errors = await readErrors(view);
    check(notes, 'no uncaught runtime errors', errors.length === 0, errors.join(' | '));
  } finally {
    view.close();
    console.log(`\n[walk6] ${notes.lines.filter((l) => l.startsWith('PASS')).length} pass · ${notes.failed} fail`);
  }
}, WALK_TIMEOUT);

/**
 * Los `<input type=number>` salen como `spinbutton` en el árbol AX de Chrome;
 * si algún día cambian a `textbox`, se respalda el otro rol.
 */
async function fillNumber(view: Bun.WebView, name: string, text: string): Promise<void> {
  const selector = await byRole(view, 'spinbutton', name, {}, 4_000)
    .catch(() => byRole(view, 'textbox', name, {}, 4_000));
  // El formulario es largo: un control fuera del viewport nunca es accionable.
  await view.evaluate(
    `document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'center' })`,
  );
  await Bun.sleep(80);
  await view.click(selector);
  await view.type(text);
}

/** El router cambia el historial sin recargar: hay que sondear `location.href`. */
async function waitForUrlMatch(view: Bun.WebView, pattern: RegExp, timeoutMs = 20_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let url = '';
  while (Date.now() < deadline) {
    url = (await view.evaluate('location.href')) as string;
    if (pattern.test(url)) return url;
    await Bun.sleep(200);
  }
  throw new Error(`URL nunca coincidió con ${pattern}; última: ${url}`);
}

/** El formulario es largo: se centra el control antes de pulsarlo. */
async function scrollTo(view: Bun.WebView, selector: string): Promise<void> {
  await view.evaluate(
    `document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'center' })`,
  );
  await Bun.sleep(80);
}

async function inputValue(view: Bun.WebView, selector: string): Promise<string> {
  return (await view.evaluate(
    `document.querySelector(${JSON.stringify(selector)})?.value ?? ''`,
  )) as string;
}

/** El Switch de Radix es un botón con `aria-checked` y `disabled`. */
async function switchState(view: Bun.WebView, selector: string): Promise<{ disabled: boolean; checked: boolean }> {
  return (await view.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)});
    return { disabled: Boolean(el?.disabled), checked: el?.getAttribute('aria-checked') === 'true' }; })()`)) as {
    disabled: boolean;
    checked: boolean;
  };
}

// ---------------------------------------------------------------------------
// Walk 7 — inventario (slice 4, plan/PLAN.md «Prove (slice 4)»): árbol,
// desarrollo, unidad con operaciones, dirección privada, proyectos y
// vocabulario. Cuenta nueva del país MX (es-MX, moneda MXN).
// ---------------------------------------------------------------------------
test('walk 7: árbol de inventario, unidad con operaciones, dirección privada, proyectos y vocabulario', async () => {
  const notes: Notes = { walk: 'walk7', lines: [], failed: 0 };
  const view = openView();
  let unidadUrl = '';
  /** Cada estado distinto pasa por axe; un FAIL es hallazgo y el walk sigue. */
  const a11y = async (label: string): Promise<void> => {
    try {
      await expectAccessible(view, `walk7 ${label}`);
      check(notes, `axe clean · ${label}`, true);
    } catch (error) {
      check(notes, `axe clean · ${label}`, false, (error as Error).message.split('\n').slice(0, 6).join(' | '));
    }
  };
  try {
    await loginView(view, CLEAN_EMAIL('7'));
    await trapErrors(view);

    // W7a — árbol vacío
    await step(view, 'walk7-arbol-vacio', async () => {
      await view.navigate(`${BASE}/inventario`);
      await trapErrors(view);
      await byRole(view, 'heading', 'Propiedades', {}, 15_000);
      const body = await waitForText(view, 'Sin propiedades con estos filtros', 15_000);
      check(notes, 'empty-state text visible', body.includes('Sin propiedades con estos filtros'), '');
      await byRole(view, 'link', 'Nueva propiedad');
      check(notes, '"Nueva propiedad" present', true);
      await a11y('arbol vacio');
    });

    // W7b — desarrollo
    await step(view, 'walk7-desarrollo', async () => {
      await clickEnabled(view, 'link', 'Nueva propiedad');
      await byRole(view, 'heading', 'Nueva propiedad', {}, 10_000);
      await a11y('formulario nueva propiedad');
      await clickEnabled(view, 'combobox', 'Tipo');
      await clickEnabled(view, 'option', 'desarrollo');
      await fill(view, 'Nombre', 'Torre Norte');
      // El formulario ya no trae "Estado": la propiedad es ofertable con "Activa".
      await clickEnabled(view, 'switch', 'Activa');
      const activa = await switchState(view, await byRole(view, 'switch', 'Activa'));
      check(notes, 'Activa ends checked (Torre Norte)', activa.checked, JSON.stringify(activa));
      await clickEnabled(view, 'button', 'Crear propiedad');
      const url = await waitForUrlMatch(view, /\/inventario\/[0-9a-f-]{36}$/);
      check(notes, 'create lands on /inventario/<uuid>', true, url);
      await byRole(view, 'heading', 'Editar propiedad', {}, 10_000);
      await a11y('detalle desarrollo');
      await saveScreenshot(view, 'walk7-desarrollo');
    });

    // W7c — validación: sin nombre y sin padre, error en español sin navegar
    await step(view, 'walk7-validacion', async () => {
      await view.navigate(`${BASE}/inventario/nueva`);
      await trapErrors(view);
      await byRole(view, 'heading', 'Nueva propiedad', {}, 10_000);
      await clickEnabled(view, 'button', 'Crear propiedad');
      const body = await waitForText(view, 'Escribe un nombre.', 10_000);
      check(notes, 'spanish field error shown', body.includes('Escribe un nombre.'), '');
      const url = (await currentUrl(view)) as string;
      check(notes, 'no navigation on invalid submit', url.endsWith('/inventario/nueva'), url);
      await saveScreenshot(view, 'walk7-validacion');
    });

    // W7d — unidad bajo Torre Norte con venta y recámaras
    await step(view, 'walk7-unidad', async () => {
      await clickEnabled(view, 'combobox', 'Parte de');
      await clickEnabled(view, 'option', 'Torre Norte · desarrollo');
      await clickEnabled(view, 'combobox', 'Subtipo');
      await clickEnabled(view, 'option', 'departamento');
      await fill(view, 'Nombre', 'Depto 101');
      await clickEnabled(view, 'switch', 'Activa');
      const activa = await switchState(view, await byRole(view, 'switch', 'Activa'));
      check(notes, 'Activa ends checked (Depto 101)', activa.checked, JSON.stringify(activa));
      await clickEnabled(view, 'button', 'Agregar operación');
      await fillNumber(view, 'Precio', '3500000');
      const moneda = await inputValue(view, await byRole(view, 'textbox', 'Moneda'));
      check(notes, 'moneda por defecto MXN', moneda === 'MXN', moneda);
      await fillNumber(view, 'recámaras', '2');
      await saveScreenshot(view, 'walk7-unidad-form');
      await clickEnabled(view, 'button', 'Crear propiedad');
      unidadUrl = await waitForUrlMatch(view, /\/inventario\/[0-9a-f-]{36}$/);
      check(notes, 'unit created on /inventario/<uuid>', true, unidadUrl);
    });

    await step(view, 'walk7-arbol-rollup', async () => {
      await clickEnabled(view, 'link', 'Volver a Inventario');
      await byRole(view, 'heading', 'Propiedades', {}, 10_000);
      await waitForText(view, '1 de 1 disponibles', 20_000);
      const rowSel = await byRole(view, 'link', 'Torre Norte', { exact: false });
      const row = (await view.evaluate(
        `document.querySelector(${JSON.stringify(rowSel)})?.textContent ?? ''`,
      )) as string;
      check(notes, 'tree shows Torre Norte rollup "1 de 1 disponibles"', /1 de 1 disponibles/.test(row), row.trim().slice(0, 200));
      check(notes, 'from-price contains 3,500,000', row.includes('3,500,000'), row.trim().slice(0, 200));
      await a11y('arbol con datos');
      await saveScreenshot(view, 'walk7-arbol');
    });

    await step(view, 'walk7-db-unidad', async () => {
      const row = await dbScalar(
        `select kind || '|' || coalesce(subtype, '') || '|' || active::text from properties where name = 'Depto 101'`,
      );
      check(notes, 'db: unit/apartment/active', row === 'unit|apartment|true', row);
      const parent = await dbScalar(
        `select count(*) from properties child join properties parent on child.parent_id = parent.id
         where child.name = 'Depto 101' and parent.name = 'Torre Norte'`,
      );
      check(notes, 'db: Depto 101 child of Torre Norte', parent === '1', parent);
      const price = await dbScalar(
        `select op.price::text || '|' || op.currency from property_operations op
         join properties p on p.id = op.property_id where p.name = 'Depto 101'`,
      );
      check(notes, 'db: sale 3500000.00 MXN', price === '3500000.00|MXN', price);
      const beds = await dbScalar(
        `select count(*) from property_specs s join properties p on p.id = s.property_id
         where p.name = 'Depto 101' and s.scope = 'unit' and s.key = 'bedrooms' and value_number = 2`,
      );
      check(notes, 'db: 2 recámaras', beds === '1', beds);
    });

    // W7e — dirección privada: el switch "Dirección privada (el asistente no la
    // comparte)" viene encendido de fábrica y la dirección se escribe en "Dirección".
    await step(view, 'walk7-direccion-privada', async () => {
      // El nombre accesible del renglón es el texto completo del enlace.
      await clickEnabled(view, 'link', 'Depto 101', { exact: false });
      await byRole(view, 'heading', 'Editar propiedad', {}, 10_000);
      await a11y('formulario editar unidad');
      const privSel = await byRole(view, 'switch', 'Dirección privada (el asistente no la comparte)');
      const priv = await switchState(view, privSel);
      check(notes, 'Dirección privada checked by default', priv.checked, JSON.stringify(priv));
      const addrSel = await byRole(view, 'textbox', 'Dirección');
      await scrollTo(view, addrSel);
      await fill(view, 'Dirección', 'Torre B, piso 4, Av. Reforma 123, Int. 401');
      await saveScreenshot(view, 'walk7-unidad-direccion');
      await clickEnabled(view, 'button', 'Guardar cambios');
      const saved = await waitForText(view, 'Cambios guardados.', 10_000);
      check(notes, 'first save succeeds', saved.includes('Cambios guardados.'));
      const row = await dbScalar(
        `select coalesce(address, 'null') || '|' || address_is_private::text from properties where name = 'Depto 101'`,
      );
      check(notes, 'db: address text and private true', row === 'Torre B, piso 4, Av. Reforma 123, Int. 401|true', row);
    });

    await step(view, 'walk7-direccion-reload', async () => {
      await view.navigate(unidadUrl);
      await trapErrors(view);
      await byRole(view, 'heading', 'Editar propiedad', {}, 15_000);
      const privSel = await byRole(view, 'switch', 'Dirección privada (el asistente no la comparte)');
      const priv = await switchState(view, privSel);
      check(notes, 'reload: Dirección privada still checked', priv.checked, JSON.stringify(priv));
      await view.evaluate(
        `document.querySelector(${JSON.stringify(privSel)})?.scrollIntoView({ block: 'center' })`,
      );
      await Bun.sleep(80);
      await view.click(privSel);
      const off = await switchState(view, privSel);
      check(notes, 'unchecking Dirección privada works', !off.checked, JSON.stringify(off));
      await clickEnabled(view, 'button', 'Guardar cambios');
      const saved = await waitForText(view, 'Cambios guardados.', 10_000);
      check(notes, 'second save succeeds', saved.includes('Cambios guardados.'));
      const row = await dbScalar(
        `select address_is_private::text from properties where name = 'Depto 101'`,
      );
      check(notes, 'db: address_is_private false', row === 'false', row);
      await saveScreenshot(view, 'walk7-direccion-reload');
    });

    await step(view, 'walk7-direccion-limpia', async () => {
      await scrollTo(view, await byRole(view, 'textbox', 'Dirección'));
      await fill(view, 'Dirección', '');
      await clickEnabled(view, 'button', 'Guardar cambios');
      const saved = await waitForText(view, 'Cambios guardados.', 10_000);
      check(notes, 'third save succeeds', saved.includes('Cambios guardados.'));
      const row = await dbScalar(
        `select coalesce(address, 'null') || '|' || address_is_private::text from properties where name = 'Depto 101'`,
      );
      check(notes, 'db: address null and private false', row === 'null|false', row);
      await saveScreenshot(view, 'walk7-direccion-limpia');
    });

    // W7f — proyectos
    await step(view, 'walk7-proyectos', async () => {
      await view.navigate(`${BASE}/inventario/proyectos`);
      await trapErrors(view);
      await byRole(view, 'heading', 'Proyectos', {}, 15_000);
      const body = await waitForText(view, 'Aún no tienes proyectos', 15_000);
      check(notes, 'projects empty state visible', body.includes('Aún no tienes proyectos'), '');
      await a11y('proyectos vacio');
      await clickEnabled(view, 'button', 'Nuevo proyecto');
      await byRole(view, 'heading', 'Nuevo proyecto', {}, 10_000);
      await fill(view, 'Nombre', 'Proyecto Norte');
      await clickEnabled(view, 'button', 'Crear proyecto');
      await byRole(view, 'heading', 'Proyecto Norte', {}, 15_000);
      const url = (await currentUrl(view)) as string;
      check(notes, 'project detail at /inventario/proyectos/<uuid>', /\/inventario\/proyectos\/[0-9a-f-]{36}$/.test(url), url);
      await a11y('detalle proyecto');
      await saveScreenshot(view, 'walk7-proyecto');
    });

    await step(view, 'walk7-proyecto-lote', async () => {
      await clickEnabled(view, 'link', 'Añadir propiedad');
      await byRole(view, 'heading', 'Nueva propiedad', {}, 10_000);
      await clickEnabled(view, 'combobox', 'Tipo');
      await clickEnabled(view, 'option', 'terreno');
      await fill(view, 'Nombre', 'Lote 7');
      await clickEnabled(view, 'switch', 'Activa');
      const activa = await switchState(view, await byRole(view, 'switch', 'Activa'));
      check(notes, 'Activa ends checked (Lote 7)', activa.checked, JSON.stringify(activa));
      const projSel = await byRole(view, 'combobox', 'Proyecto');
      const projText = (await view.evaluate(
        `document.querySelector(${JSON.stringify(projSel)})?.textContent ?? ''`,
      )) as string;
      check(notes, 'project preselected from the query', projText.includes('Proyecto Norte'), projText.trim());
      await clickEnabled(view, 'button', 'Crear propiedad');
      await waitForUrlMatch(view, /\/inventario\/[0-9a-f-]{36}$/);
      await clickEnabled(view, 'link', 'Volver a Inventario');
      // El h2 del grupo va en CSS uppercase: el nombre accesible llega en mayúsculas.
      await byRole(view, 'heading', 'Proyecto Norte', { ignoreCase: true }, 10_000);
      const loteSel = await byRole(view, 'link', 'Lote 7', { exact: false });
      const group = (await view.evaluate(
        `document.querySelector(${JSON.stringify(loteSel)})?.closest('section')?.querySelector('h2')?.textContent ?? ''`,
      )) as string;
      check(notes, 'Lote 7 appears under the project group', group === 'Proyecto Norte', `group="${group}"`);
      check(notes, 'tree lists Lote 7', (await bodyText(view)).includes('Lote 7'), '');
      await a11y('arbol con proyecto');
      await saveScreenshot(view, 'walk7-arbol-proyecto');
    });

    // W7g — vocabulario: sobreescribir y restablecer
    await step(view, 'walk7-vocabulario-editar', async () => {
      await view.navigate(`${BASE}/ajustes/vocabulario`);
      await trapErrors(view);
      await byRole(view, 'heading', 'Ajustes', {}, 15_000);
      await fill(view, 'Buscar', 'departamento');
      await waitForRoleCount(view, 'button', 'Editar', 1, {}, 10_000);
      check(notes, 'search "departamento" leaves exactly one editable entry', true);
      await clickEnabled(view, 'button', 'Editar');
      await fill(view, 'Etiqueta', '');
      await fill(view, 'Etiqueta', 'Depa');
      await clickEnabled(view, 'button', 'Guardar');
      // La etiqueta ya no es "departamento": rebuscar con "depa" para verla.
      await fill(view, 'Buscar', '');
      await fill(view, 'Buscar', 'depa');
      await waitForText(view, 'Personalizado', 10_000);
      const body = await bodyText(view);
      check(notes, 'entry shows "Depa" with Personalizado badge', /\bdepa\b/i.test(body) && /\bpersonalizado\b/i.test(body), '');
      await saveScreenshot(view, 'walk7-vocabulario');
    });

    await step(view, 'walk7-vocabulario-arbol', async () => {
      await view.navigate(`${BASE}/inventario`);
      await trapErrors(view);
      await byRole(view, 'heading', 'Propiedades', {}, 15_000);
      const rowSel = await byRole(view, 'link', 'Depto 101', { exact: false }, 20_000);
      const deadline = Date.now() + 15_000;
      let row = '';
      while (Date.now() < deadline) {
        row = (await view.evaluate(
          `document.querySelector(${JSON.stringify(rowSel)})?.textContent ?? ''`,
        )) as string;
        if (/· Depa(?![a-z])/.test(row)) break;
        await Bun.sleep(250);
      }
      check(notes, 'tree shows "Depa" on Depto 101', /· Depa(?![a-z])/.test(row), row.trim().slice(0, 200));
      await saveScreenshot(view, 'walk7-arbol-depa');
    });

    await step(view, 'walk7-vocabulario-reset', async () => {
      await view.navigate(`${BASE}/ajustes/vocabulario`);
      await trapErrors(view);
      await byRole(view, 'heading', 'Ajustes', {}, 15_000);
      // La etiqueta ya no es "departamento": "depa" sigue encontrando la llave.
      await fill(view, 'Buscar', 'depa');
      await waitForRoleCount(view, 'button', 'Editar', 1, {}, 10_000);
      await clickEnabled(view, 'button', 'Restablecer');
      await byRole(view, 'heading', 'Restablecer palabras', {}, 10_000);
      await a11y('dialogo restablecer');
      // El fondo queda aria-hidden dentro del modal: solo hay un "Restablecer".
      await clickEnabled(view, 'button', 'Restablecer');
      const deadline = Date.now() + 15_000;
      let body = '';
      while (Date.now() < deadline) {
        body = await bodyText(view);
        if (!/\bpersonalizado\b/i.test(body) && /\bdepartamento\b/i.test(body)) break;
        await Bun.sleep(250);
      }
      check(notes, 'reset restores base wording', !/\bpersonalizado\b/i.test(body) && /\bdepartamento\b/i.test(body), body.slice(0, 200));
      await saveScreenshot(view, 'walk7-vocabulario-reset');
    });

    await step(view, 'walk7-vocabulario-restaurado', async () => {
      await view.navigate(`${BASE}/inventario`);
      await trapErrors(view);
      await byRole(view, 'heading', 'Propiedades', {}, 15_000);
      const rowSel = await byRole(view, 'link', 'Depto 101', { exact: false }, 20_000);
      const deadline = Date.now() + 15_000;
      let row = '';
      while (Date.now() < deadline) {
        row = (await view.evaluate(
          `document.querySelector(${JSON.stringify(rowSel)})?.textContent ?? ''`,
        )) as string;
        if (/· departamento(?![a-z])/.test(row)) break;
        await Bun.sleep(250);
      }
      check(notes, 'tree shows "departamento" again', /· departamento(?![a-z])/.test(row), row.trim().slice(0, 200));
      await saveScreenshot(view, 'walk7-arbol-restaurado');
    });

    // W7h — 900 px en el formulario de la unidad
    await step(view, 'walk7-narrow-900', async () => {
      await view.cdp('Emulation.setDeviceMetricsOverride', {
        width: 900,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await view.navigate(unidadUrl);
      await trapErrors(view);
      await byRole(view, 'heading', 'Editar propiedad', {}, 15_000);
      await byRole(view, 'textbox', 'Nombre', {}, 10_000);
      await byRole(view, 'button', 'Guardar cambios', {}, 10_000);
      check(notes, 'form usable at 900px (name field and save button reachable)', true);
      const probe = (await view.evaluate(
        '({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })',
      )) as { sw: number; iw: number };
      check(notes, 'no horizontal page scroll at 900px', probe.sw <= probe.iw, `scrollWidth=${probe.sw} innerWidth=${probe.iw}`);
      await saveScreenshot(view, 'walk7-narrow-900');
      await view.cdp('Emulation.clearDeviceMetricsOverride', {});
    });

    const errors = await readErrors(view);
    check(notes, 'no uncaught runtime errors', errors.length === 0, errors.join(' | '));
  } finally {
    view.close();
    console.log(`\n[walk7] ${notes.lines.filter((l) => l.startsWith('PASS')).length} pass · ${notes.failed} fail`);
  }
}, WALK_TIMEOUT);
