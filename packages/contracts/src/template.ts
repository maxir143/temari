import { z } from 'zod';

export const TEMPLATE_VARS = ['agent.name', 'account.name', 'lead.name'] as const;
export type TemplateVar = (typeof TEMPLATE_VARS)[number];

/** Variables allowed in the presentation, which renders into the system prompt. */
export const PRESENTATION_VARS = ['agent.name', 'account.name'] as const satisfies readonly TemplateVar[];

const TEMPLATE_TOKEN = /\{\{\s*([^{}]+?)\s*\}\}/g;

/** Variable names used by a template, in first-appearance order without duplicates. */
export function templateVars(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(TEMPLATE_TOKEN)) {
    const name = match[1]!.trim();
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

/** Replaces known variables, renders missing values empty and cleans the leftover gaps. */
export function renderTemplate(
  text: string,
  values: Partial<Record<TemplateVar, string>>,
): string {
  const rendered = text.replace(TEMPLATE_TOKEN, (token, rawName: string) => {
    const name = rawName.trim();
    if (!(TEMPLATE_VARS as readonly string[]).includes(name)) return token;
    return values[name as TemplateVar] ?? '';
  });
  return rendered
    .replace(/ {2,}/g, ' ')
    .trim()
    .replace(/^,\s*/, '')
    .trim();
}

/** Zod refinement: only the given template variables are allowed. */
export function checkTemplateVars(
  value: string | null | undefined,
  ctx: z.RefinementCtx,
  allowed: readonly string[] = TEMPLATE_VARS,
): void {
  if (value === null || value === undefined) return;
  for (const name of templateVars(value)) {
    if (!allowed.includes(name)) {
      ctx.addIssue({ code: 'custom', message: `unknown template variable: ${name}` });
    }
  }
}
