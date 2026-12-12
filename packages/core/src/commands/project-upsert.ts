import { projectUpsert } from '@temari/contracts';
import { upsertProject } from '../inventory/project.ts';
import type { Handler } from '../pipeline.ts';

export const projectUpsertHandler: Handler = async (tx, input, ctx) => {
  const parsed = projectUpsert.input.parse(input);
  return upsertProject(tx, parsed, ctx);
};
