import { describe, expect, it } from 'vitest';
import { checkTemplateVars, PRESENTATION_VARS, renderTemplate, TEMPLATE_VARS, templateVars } from './template.ts';

describe('templates', () => {
  it('renders all three template variables', () => {
    const text = 'Soy {{agent.name}} de {{account.name}} para {{lead.name}}.';
    expect(templateVars(text)).toEqual([...TEMPLATE_VARS].sort((a, b) =>
      text.indexOf(a) - text.indexOf(b)));
    expect(renderTemplate(text, {
      'agent.name': 'Sofía',
      'account.name': 'Casa Norte',
      'lead.name': 'Ana',
    })).toBe('Soy Sofía de Casa Norte para Ana.');
  });

  it('renders a missing agent name out of the named default presentation', () => {
    expect(renderTemplate('{{agent.name}}, asistente virtual de {{account.name}}', {
      'account.name': 'Casa Norte',
    })).toBe('asistente virtual de Casa Norte');
    expect(renderTemplate('asistente virtual de {{account.name}}', {
      'account.name': 'Casa Norte',
    })).toBe('asistente virtual de Casa Norte');
  });

  it('limits presentation variables to agent.name and account.name', () => {
    expect([...PRESENTATION_VARS]).toEqual(['agent.name', 'account.name']);
    const issues: string[] = [];
    checkTemplateVars('Hola {{lead.name}}', {
      addIssue: (issue: { message: string }) => issues.push(issue.message),
    } as never, PRESENTATION_VARS);
    expect(issues).toEqual(['unknown template variable: lead.name']);
  });

  it('finds variables with extra whitespace inside the braces', () => {
    expect(templateVars('Hola {{  agent.name  }}, de {{ account.name }}')).toEqual([
      'agent.name',
      'account.name',
    ]);
  });
});
