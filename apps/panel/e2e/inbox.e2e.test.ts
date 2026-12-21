import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  api,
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

type Fixture = { name: string; phone: string };

// Names and phones generated with faker (es_MX, seeds 540, 5402 and 9071).
const manualLead: Fixture = { name: 'Germán Uribe Rascón', phone: '5321-377-223' };
const uno: Fixture = { name: 'Joaquín Pulido Sauceda', phone: '+52 55 97741647' };
const dos: Fixture = { name: 'Rocio Sevilla Valenzuela', phone: '+52 55 53844760' };
const tres: Fixture = { name: 'Olivia Olivera Ontiveros', phone: '+52 55 41486057' };
const detalle: Fixture = { name: 'Ester Perea Sauceda', phone: '+52 55 62328392' };
const asistente: Fixture = { name: 'Gabriela Concepción de Ponce', phone: '+52 55 48377551' };
const baja: Fixture = { name: 'Cristobal Ballesteros Cavazos', phone: '+52 55 45034745' };

const inboxEmail = 'e2e-inbox@ejemplo.test';
const channelEmail = 'e2e-inbox-channel@ejemplo.test';

async function expectStatus(view: Bun.WebView, text: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (true) {
    if ((await statusTexts(view)).some((value) => value.includes(text))) return;
    if (Date.now() >= deadline) {
      throw new Error(`No status or alert contains "${text}"`);
    }
    await Bun.sleep(100);
  }
}

function normalized(phone: string): string {
  return phone.replace(/\s/g, '');
}

async function seedLead(view: Bun.WebView, lead: Fixture): Promise<string> {
  const { status, body } = await api(view, '/v1/commands/lead.ingest', {
    name: lead.name,
    contacts: [{ kind: 'phone', value: lead.phone }],
    source: 'api',
    ref_source: 'e2e',
    ref_id: `e2e-inbox-${crypto.randomUUID()}`,
  });
  expect(status).toBe(200);
  const leadId = (body as { lead_id?: string }).lead_id;
  if (typeof leadId !== 'string') throw new Error(`lead.ingest failed: ${JSON.stringify(body)}`);
  return leadId;
}

async function seedLeads(view: Bun.WebView, leads: Fixture[]): Promise<string[]> {
  const ids: string[] = [];
  for (const lead of leads) ids.push(await seedLead(view, lead));
  return ids;
}

async function waitForLeadUrl(view: Bun.WebView): Promise<string> {
  const deadline = Date.now() + 10_000;
  while (true) {
    const url = await currentUrl(view);
    if (/\/conversaciones\/[0-9a-f-]{36}$/.test(url)) return url;
    if (Date.now() >= deadline) throw new Error(`No lead detail URL appeared, got ${url}`);
    await Bun.sleep(100);
  }
}

async function reloadList(view: Bun.WebView, stage: string, leads: Fixture[]): Promise<void> {
  await step(view, `${stage}-load`, async () => {
    await view.navigate(`${BASE}/`);
    await view.reload();
    await byRole(view, 'region', 'Lista de leads');
    for (const lead of leads) await byRole(view, 'link', lead.name, { exact: false });
    await expectAccessible(view, `${stage} inbox with leads`);
  });
}

async function openLead(
  view: Bun.WebView,
  stage: string,
  lead: Fixture,
  leadId: string,
): Promise<string> {
  const url = `${BASE}/conversaciones/${leadId}`;
  await step(view, `${stage}-open`, async () => {
    await view.click(await byRole(view, 'link', lead.name, { exact: false }));
    await waitForUrl(view, url);
    await byRole(view, 'heading', lead.name);
    await expectAccessible(view, `${stage} lead detail`);
  });
  return url;
}

describe('inbox without a channel', () => {
  let view!: Bun.WebView;

  beforeAll(async () => {
    view = openView();
    await step(view, 'inbox-login', () => login(view, inboxEmail));
  });

  afterAll(() => {
    view.close();
  });

  test('inbox list and search show, filter and restore the seeded leads', async () => {
    await step(view, 'list-seed', () => seedLeads(view, [uno, dos, tres]));
    await reloadList(view, 'list', [uno, dos, tres]);

    await step(view, 'search-filter', async () => {
      await fill(view, 'Buscar leads', 'Pulido');
      await byRole(view, 'link', uno.name, { exact: false });
      await waitForRoleCount(view, 'link', dos.name, 0, { exact: false });
      await waitForRoleCount(view, 'link', tres.name, 0, { exact: false });
    });

    await step(view, 'search-clear', async () => {
      await fill(view, 'Buscar leads', '');
      await byRole(view, 'link', dos.name, { exact: false });
      await byRole(view, 'link', tres.name, { exact: false });
    });
  });

  test('opening a lead shows its detail and back returns to the inbox', async () => {
    const [leadId] = await step(view, 'detail-seed', () => seedLeads(view, [detalle]));
    if (!leadId) throw new Error('lead.ingest returned no id');
    await reloadList(view, 'detail', [detalle]);
    await openLead(view, 'detail', detalle, leadId);

    await step(view, 'detail-contact', async () => {
      await byRole(view, 'button', `Copiar ${normalized(detalle.phone)}`);
    });

    await step(view, 'detail-back', async () => {
      await view.evaluate('history.back()');
      await waitForUrl(view, `${BASE}/conversaciones`);
      await byRole(view, 'region', 'Lista de leads');
    });
  });

  test('W2 manual lead from the inbox lands in the list with a manual inquiry', async () => {
    await step(view, 'w2-inbox', async () => {
      await view.navigate(`${BASE}/`);
      await view.reload();
      await byRole(view, 'region', 'Lista de leads');
      await expectAccessible(view, 'w2 inbox');
    });

    await step(view, 'w2-empty-submit', async () => {
      await click(view, 'button', 'Nuevo lead');
      await byRole(view, 'dialog', 'Nuevo lead');
      await expectAccessible(view, 'w2 new lead dialog');
      await click(view, 'button', 'Crear lead');
      await expectStatus(view, 'Escribe un teléfono o un correo.');
      await expectAccessible(view, 'w2 new lead error');
      await saveScreenshot(view, 'w2-manual-lead-error');
    });

    const detailUrl = await step(view, 'w2-create', async () => {
      await fill(view, 'Nombre (opcional)', manualLead.name);
      await fill(view, 'Teléfono', manualLead.phone);
      await click(view, 'button', 'Crear lead');
      const url = await waitForLeadUrl(view);
      await byRole(view, 'heading', manualLead.name);
      await expectAccessible(view, 'w2 lead detail');
      await saveScreenshot(view, 'w2-manual-lead-detail');
      return url;
    });

    const leadId = detailUrl.split('/').pop();
    if (!leadId) throw new Error(`No lead id in ${detailUrl}`);
    await step(view, 'w2-db', async () => {
      const inquiries = await dbScalar(
        `select count(*) from lead_inquiries where lead_id = '${leadId}' and source = 'manual'`,
      );
      expect(inquiries).toBe('1');
    });

    await step(view, 'w2-list-row', async () => {
      await view.navigate(`${BASE}/`);
      await byRole(view, 'link', manualLead.name, { exact: false });
      await expectAccessible(view, 'w2 inbox with manual lead');
    });
  });
});

describe('inbox with a channel', () => {
  let view!: Bun.WebView;

  beforeAll(async () => {
    view = openView();
    await step(view, 'inbox-channel-login', () => login(view, channelEmail));
  });

  afterAll(() => {
    view.close();
  });

  test('assistant handoff, resume and opt-out survive a reload', async () => {
    const [leadId, optOutId] = await step(view, 'assistant-seed', async () => {
      const ids = await seedLeads(view, [asistente, baja]);
      const optOutLeadId = ids[1];
      if (!optOutLeadId) throw new Error('lead.ingest returned no ids');
      const inbound = await api(view, '/v1/commands/message.receive', {
        lead_id: optOutLeadId,
        body: 'Baja',
      });
      expect(inbound.status).toBe(200);
      return ids;
    });
    if (!leadId || !optOutId) throw new Error('lead.ingest returned no ids');
    await reloadList(view, 'assistant', [asistente, baja]);
    const detailUrl = await openLead(view, 'assistant', asistente, leadId);

    await step(view, 'assistant-handoff', async () => {
      await click(view, 'button', 'Tomar control');
      await byRole(view, 'button', 'Reactivar asistente');
      await view.reload();
      await waitForUrl(view, detailUrl);
      await byRole(view, 'button', 'Reactivar asistente');
    });

    await step(view, 'assistant-resume', async () => {
      await click(view, 'button', 'Reactivar asistente');
      await byRole(view, 'button', 'Tomar control');
      await view.reload();
      await waitForUrl(view, detailUrl);
      await byRole(view, 'button', 'Tomar control');
    });

    const optOutUrl = await openLead(view, 'opt-out', baja, optOutId);
    await step(view, 'opt-out-request', async () => {
      await expectStatus(view, 'El lead pidió no recibir más mensajes.');
    });

    await step(view, 'opt-out-confirm', async () => {
      await click(view, 'button', 'Confirmar baja');
      await byRole(view, 'dialog', 'Confirmar baja');
      await expectAccessible(view, 'confirm opt-out dialog');
      await click(view, 'button', 'Confirmar baja');
      await expectStatus(view, 'Este lead dio de baja. No se le enviarán mensajes.');
      await view.reload();
      await waitForUrl(view, optOutUrl);
      await expectStatus(view, 'Este lead dio de baja. No se le enviarán mensajes.');
    });
  });
});
