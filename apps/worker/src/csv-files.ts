import { csvSourceMapper, RetryableError } from '@temari/adapters';
import {
  accountFromSource,
  csvFileLoadV1,
  type CommandName,
  type CsvDuplicateStrategy,
  type CsvTarget,
  type EventEnvelope,
  type EventType,
} from '@temari/contracts';
import {
  applyMapping,
  csvRowPayload,
  executeCommand,
  loadCsvFileWork,
  type CommandContext,
  type Db,
  type Handler,
} from '@temari/core';
import type { Subscriber } from './subscribers.ts';

type CsvFileDeps = {
  db: Db;
  handlers?: Partial<Record<CommandName, Handler>>;
};

function workerContext(accountId: string, envelope: EventEnvelope): CommandContext {
  return {
    accountId,
    actor: { type: 'system', id: 'worker' },
    correlationId: envelope.id,
  };
}

/**
 * One bounded batch: map each pending row, then run it through the existing
 * transform + load path. A failing row is flagged and skipped, never aborts the file.
 */
export async function loadCsvFileBatch(
  { db, handlers }: CsvFileDeps,
  accountId: string,
  envelope: EventEnvelope,
  fileId: string,
): Promise<void> {
  const work = await loadCsvFileWork(db, accountId, fileId);
  if (!work || work.file.status !== 'loading') return;
  // The mapping the file was tested and started with, never the account's current template:
  // a template edited after approval must not reach a load that was proven for another revision.
  // Frozen for the whole load: `csv_file.test` refuses a file in `loading` status, so every
  // batch of a multi-run load reads the same revision.
  const mapping = work.file.mapping;
  if (!mapping) return;

  const ctx = workerContext(accountId, envelope);
  const category = work.file.category as CsvTarget;
  const strategy = work.file.duplicateStrategy as CsvDuplicateStrategy;

  for (const row of work.rows) {
    const { row: values, row_index: rowIndex } = csvRowPayload(row.payload);
    const mapped = applyMapping(values, mapping, category);

    if (mapped.errors.length > 0) {
      await executeCommand(db, 'inbound.transform', {
        inbound_record_id: row.id,
        error: mapped.errors.join('; ').slice(0, 500),
      }, ctx, handlers);
      continue;
    }

    try {
      const neutral = csvSourceMapper({
        row_index: rowIndex,
        target: category,
        values: mapped.values,
      });
      await executeCommand(db, 'inbound.transform', {
        inbound_record_id: row.id,
        ...neutral,
      }, ctx, handlers);
      await executeCommand(db, 'inbound.load', {
        inbound_record_id: row.id,
        // Properties upsert by external_id; ingest ignores it there.
        duplicate_strategy: strategy,
      }, ctx, handlers);
    } catch (error) {
      // One row the mapper or the target rejects is flagged and skipped; the file keeps loading.
      if (error instanceof RetryableError) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      await executeCommand(db, 'inbound.transform', {
        inbound_record_id: row.id,
        error: reason.slice(0, 500),
      }, ctx, handlers);
    }
  }

  // Counters, status and the proven flag all derive from the rows just touched.
  await executeCommand(db, 'csv_file.settle', { file_id: work.file.id }, ctx, handlers);
}

/** The file-load lane: subscribes to the per-file job the commands emit. */
export function createCsvFileSubscribers(
  deps: CsvFileDeps,
): Partial<Record<EventType, Subscriber[]>> {
  return {
    [csvFileLoadV1.type]: [
      async (envelope) => {
        const { file_id } = csvFileLoadV1.data.parse(envelope.data);
        const accountId = accountFromSource(envelope.source);
        if (!accountId) throw new Error('csv file event has no account');
        await loadCsvFileBatch(deps, accountId, envelope, file_id);
      },
    ],
  };
}
