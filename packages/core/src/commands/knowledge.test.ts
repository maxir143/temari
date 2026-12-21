import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accountA, accountB, freshDb } from '../conversations/test-support.ts';
import { executeCommand, executeQuery } from '../index.ts';
import type { CommandContext } from '../pipeline.ts';

function context(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'knowledge_test',
    scopes: ['properties:write', 'properties:read'],
  };
}

type UpsertOutput = { note_id: string; created: boolean };
type ListOutput = {
  notes: Array<{
    note_id: string;
    title: string;
    body: string;
    topic: 'general' | 'complaint' | 'legal';
    updated_at: string;
  }>;
  next_cursor: string | null;
};
type SearchOutput = {
  notes: Array<{
    note_id: string;
    title: string;
    body: string;
    topic: 'general' | 'complaint' | 'legal';
  }>;
};

describe('knowledge notes', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('creates a note and lists it', async () => {
    const created = await executeCommand(db, 'knowledge.upsert', {
      title: 'Zona Del Valle',
      body: 'Del Valle es una colonia céntrica con transporte y servicios.',
    }, context(accountA)) as UpsertOutput;
    expect(created.created).toBe(true);

    const listed = await executeQuery(db, 'knowledge.list', {}, context(accountA)) as ListOutput;
    expect(listed.notes).toEqual([{
      note_id: created.note_id,
      title: 'Zona Del Valle',
      body: 'Del Valle es una colonia céntrica con transporte y servicios.',
      topic: 'general',
      updated_at: expect.any(String),
    }]);
    expect(listed.next_cursor).toBeNull();
  });

  it('updates title and body and moves the note first in the list', async () => {
    const first = await executeCommand(db, 'knowledge.upsert', {
      title: 'Primera nota',
      body: 'Contenido original',
    }, context(accountA)) as UpsertOutput;
    await new Promise((resolve) => setTimeout(resolve, 2));
    await executeCommand(db, 'knowledge.upsert', {
      title: 'Segunda nota',
      body: 'Otro contenido',
    }, context(accountA));
    await new Promise((resolve) => setTimeout(resolve, 2));

    const updated = await executeCommand(db, 'knowledge.upsert', {
      note_id: first.note_id,
      title: 'Primera nota editada',
      body: 'Contenido actualizado',
    }, context(accountA)) as UpsertOutput;
    expect(updated).toEqual({ note_id: first.note_id, created: false });

    const listed = await executeQuery(db, 'knowledge.list', {}, context(accountA)) as ListOutput;
    expect(listed.notes.map((note) => [note.title, note.body])).toEqual([
      ['Primera nota editada', 'Contenido actualizado'],
      ['Segunda nota', 'Otro contenido'],
    ]);
  });

  it('deletes a note and reports not_found for missing updates and deletes', async () => {
    const created = await executeCommand(db, 'knowledge.upsert', {
      title: 'Nota temporal',
      body: 'Se va a borrar',
    }, context(accountA)) as UpsertOutput;

    await expect(executeCommand(db, 'knowledge.delete', {
      note_id: created.note_id,
    }, context(accountA))).resolves.toEqual({ deleted: true });

    const listed = await executeQuery(db, 'knowledge.list', {}, context(accountA)) as ListOutput;
    expect(listed.notes).toEqual([]);

    const missing = '018f0000-0000-7000-8000-0000000000ff';
    await expect(executeCommand(db, 'knowledge.upsert', {
      note_id: missing, title: 'Fantasma', body: 'No existe',
    }, context(accountA))).rejects.toMatchObject({ code: 'not_found' });
    await expect(executeCommand(db, 'knowledge.delete', {
      note_id: missing,
    }, context(accountA))).rejects.toMatchObject({ code: 'not_found' });
  });

  it('keeps notes isolated per account for list, search, update and delete', async () => {
    const created = await executeCommand(db, 'knowledge.upsert', {
      title: 'Créditos Infonavit',
      body: 'Aceptamos crédito Infonavit y Fovissste.',
    }, context(accountA)) as UpsertOutput;

    const listed = await executeQuery(db, 'knowledge.list', {}, context(accountB)) as ListOutput;
    expect(listed.notes).toEqual([]);
    const searched = await executeQuery(db, 'knowledge.search', {
      text: 'Infonavit',
    }, context(accountB)) as SearchOutput;
    expect(searched.notes).toEqual([]);

    await expect(executeCommand(db, 'knowledge.upsert', {
      note_id: created.note_id, title: 'Ajena', body: 'No tocar',
    }, context(accountB))).rejects.toMatchObject({ code: 'not_found' });
    await expect(executeCommand(db, 'knowledge.delete', {
      note_id: created.note_id,
    }, context(accountB))).rejects.toMatchObject({ code: 'not_found' });

    const own = await executeQuery(db, 'knowledge.list', {}, context(accountA)) as ListOutput;
    expect(own.notes.map((note) => note.title)).toEqual(['Créditos Infonavit']);
  });

  it('validates empty or too-long titles and bodies', async () => {
    const valid = { title: 'Título', body: 'Cuerpo' };
    for (const input of [
      { ...valid, title: '' },
      { ...valid, title: '   ' },
      { ...valid, title: 'x'.repeat(121) },
      { ...valid, body: '' },
      { ...valid, body: '   ' },
      { ...valid, body: 'x'.repeat(4001) },
    ]) {
      await expect(executeCommand(db, 'knowledge.upsert', input, context(accountA)))
        .rejects.toMatchObject({ code: 'invalid_input' });
    }
  });

  it('searches with Spanish stemming, accent folding, any word and safe punctuation', async () => {
    const credits = await executeCommand(db, 'knowledge.upsert', {
      title: 'Créditos Infonavit',
      body: 'Aceptamos crédito Infonavit, Fovissste y bancario.',
    }, context(accountA)) as UpsertOutput;
    await executeCommand(db, 'knowledge.upsert', {
      title: 'Cuota de mantenimiento',
      body: 'La cuota de mantenimiento cubre vigilancia y áreas comunes.',
    }, context(accountA));
    const apartment = await executeCommand(db, 'knowledge.upsert', {
      title: 'Departamento en Del Valle',
      body: 'Departamento de dos recámaras cerca del Metro.',
    }, context(accountA)) as UpsertOutput;

    const byAccentlessWord = await executeQuery(db, 'knowledge.search', {
      text: 'credito',
    }, context(accountA)) as SearchOutput;
    expect(byAccentlessWord.notes.map((note) => note.note_id)).toEqual([credits.note_id]);

    const byQuestion = await executeQuery(db, 'knowledge.search', {
      text: '¿Cuánto cuesta el mantenimiento?',
    }, context(accountA)) as SearchOutput;
    expect(byQuestion.notes[0]?.title).toBe('Cuota de mantenimiento');

    const byPlural = await executeQuery(db, 'knowledge.search', {
      text: 'departamentos',
    }, context(accountA)) as SearchOutput;
    expect(byPlural.notes.map((note) => note.note_id)).toEqual([apartment.note_id]);

    const onlyStopWords = await executeQuery(db, 'knowledge.search', {
      text: '¿y?',
    }, context(accountA)) as SearchOutput;
    expect(onlyStopWords.notes).toEqual([]);

    const punctuation = await executeQuery(db, 'knowledge.search', {
      text: '¿?¡!&|:()\'',
    }, context(accountA)) as SearchOutput;
    expect(punctuation.notes).toEqual([]);

    const punctuationWithWord = await executeQuery(db, 'knowledge.search', {
      text: '¿Infonavit? & (|) \'crédito\'',
    }, context(accountA)) as SearchOutput;
    expect(punctuationWithWord.notes.map((note) => note.note_id)).toContain(credits.note_id);
  });

  it('respects the search limit and defaults to five', async () => {
    for (let i = 0; i < 6; i += 1) {
      await executeCommand(db, 'knowledge.upsert', {
        title: `Nota de zona ${i}`,
        body: 'Información de la zona con mantenimiento y crédito.',
      }, context(accountA));
    }

    const limited = await executeQuery(db, 'knowledge.search', {
      text: 'zona', limit: 2,
    }, context(accountA)) as SearchOutput;
    expect(limited.notes).toHaveLength(2);

    const defaults = await executeQuery(db, 'knowledge.search', {
      text: 'zona',
    }, context(accountA)) as SearchOutput;
    expect(defaults.notes).toHaveLength(5);
  });

  it('keeps the stored topic when an update omits it and lists each note topic', async () => {
    const legal = await executeCommand(db, 'knowledge.upsert', {
      title: 'Cláusula de rescisión',
      body: 'El contrato puede rescindirse con 30 días de aviso.',
      topic: 'legal',
    }, context(accountA)) as UpsertOutput;
    const complaint = await executeCommand(db, 'knowledge.upsert', {
      title: 'Queja por demora',
      body: 'Respondemos las quejas por demora en 48 horas.',
      topic: 'complaint',
    }, context(accountA)) as UpsertOutput;

    await executeCommand(db, 'knowledge.upsert', {
      note_id: legal.note_id,
      title: 'Cláusula de rescisión actualizada',
      body: 'El contrato puede rescindirse con 30 días de aviso escrito.',
    }, context(accountA));

    const listed = await executeQuery(db, 'knowledge.list', {}, context(accountA)) as ListOutput;
    expect(Object.fromEntries(listed.notes.map((note) => [note.note_id, note.topic]))).toEqual({
      [legal.note_id]: 'legal',
      [complaint.note_id]: 'complaint',
    });
  });

  it('filters search by topic', async () => {
    const complaint = await executeCommand(db, 'knowledge.upsert', {
      title: 'Queja por demora en entrega',
      body: 'Si la entrega se retrasa, responde esta queja con tu número de contrato.',
      topic: 'complaint',
    }, context(accountA)) as UpsertOutput;
    await executeCommand(db, 'knowledge.upsert', {
      title: 'Contrato de compraventa',
      body: 'El contrato de compraventa se firma ante notario.',
      topic: 'legal',
    }, context(accountA));
    await executeCommand(db, 'knowledge.upsert', {
      title: 'Preguntas generales',
      body: 'Las dudas generales sobre el contrato se responden por este medio.',
    }, context(accountA));

    const complaintResults = await executeQuery(db, 'knowledge.search', {
      text: 'contrato',
      topic: 'complaint',
    }, context(accountA)) as SearchOutput;
    expect(complaintResults.notes).toEqual([{
      note_id: complaint.note_id,
      title: 'Queja por demora en entrega',
      body: 'Si la entrega se retrasa, responde esta queja con tu número de contrato.',
      topic: 'complaint',
    }]);

    const legalResults = await executeQuery(db, 'knowledge.search', {
      text: 'contrato',
      topic: 'legal',
    }, context(accountA)) as SearchOutput;
    expect(legalResults.notes.map((note) => note.topic)).toEqual(['legal']);
  });

  it('rejects creating a 501st note in an account', async () => {
    for (let i = 0; i < 500; i += 1) {
      await executeCommand(db, 'knowledge.upsert', {
        title: `Nota ${i}`,
        body: 'Cuerpo de la nota.',
      }, context(accountA));
    }
    await expect(executeCommand(db, 'knowledge.upsert', {
      title: 'Nota 501',
      body: 'Cuerpo de la nota.',
    }, context(accountA))).rejects.toMatchObject({ code: 'invalid_input' });
  });
});
