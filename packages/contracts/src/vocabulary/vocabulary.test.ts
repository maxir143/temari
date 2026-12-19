import { describe, expect, it } from 'vitest';
import {
  EN_GB_VOCABULARY,
  EN_VOCABULARY,
  ES_ES_VOCABULARY,
  ES_MX_VOCABULARY,
  VOCABULARY_LOCALES,
  vocabularyEntry,
  vocabularyKeys,
  vocabularyLookup,
  resolvePropertyKind,
} from './index.ts';
import type { VocabularyKey } from './index.ts';

const DELTAS = [EN_GB_VOCABULARY, ES_ES_VOCABULARY];

describe('vocabulary', () => {
  it('resolves every key to a non-empty label in each locale', () => {
    const keys = vocabularyKeys();
    expect(keys.length).toBeGreaterThan(0);
    for (const locale of VOCABULARY_LOCALES) {
      for (const key of keys) {
        const entry = vocabularyEntry(locale, key);
        expect(entry.label.trim().length, `${locale} ${key}`).toBeGreaterThan(0);
      }
    }
  });

  it('falls back es-ES to es-MX where it holds no entry, and uses its own where it does', () => {
    expect(vocabularyEntry('es-ES', 'spec.bathrooms')).toBe(ES_MX_VOCABULARY['spec.bathrooms']);
    expect(vocabularyEntry('es-ES', 'spec.bedrooms')).toBe(ES_ES_VOCABULARY['spec.bedrooms']);
    expect(vocabularyEntry('es-ES', 'spec.bedrooms')).not.toBe(ES_MX_VOCABULARY['spec.bedrooms']);
  });

  it('falls back en-GB to en where it holds no entry, and uses its own where it does', () => {
    expect(vocabularyEntry('en-GB', 'spec.bathrooms')).toBe(EN_VOCABULARY['spec.bathrooms']);
    expect(vocabularyEntry('en-GB', 'spec.elevator')).toBe(EN_GB_VOCABULARY['spec.elevator']);
    expect(vocabularyEntry('en-GB', 'spec.elevator')).not.toBe(EN_VOCABULARY['spec.elevator']);
  });

  it('keeps labels unique within a domain per locale', () => {
    for (const locale of VOCABULARY_LOCALES) {
      const labelsByDomain = new Map<string, string[]>();
      for (const key of vocabularyKeys()) {
        const domain = key.split('.').slice(0, -1).join('.');
        const labels = labelsByDomain.get(domain) ?? [];
        labels.push(vocabularyEntry(locale, key).label);
        labelsByDomain.set(domain, labels);
      }
      for (const [domain, labels] of labelsByDomain) {
        expect(new Set(labels).size, `${locale} domain ${domain}`).toBe(labels.length);
      }
    }
  });

  it('holds no stale key in a delta file', () => {
    const keys = vocabularyKeys() as readonly string[];
    for (const delta of DELTAS) {
      for (const key of Object.keys(delta)) {
        expect(keys).toContain(key);
      }
    }
  });

  it('throws on an unknown key', () => {
    expect(() => vocabularyEntry('en', 'spec.not_a_spec' as VocabularyKey)).toThrow();
    expect(() => vocabularyEntry('en', 'bedrooms' as VocabularyKey)).toThrow();
  });

  it('resolves a labeled word to its key, ignoring case and accents', () => {
    expect(vocabularyLookup('Departamento', { domain: 'subtype.unit' })).toEqual(['subtype.unit.apartment']);
    expect(vocabularyLookup('ALBERCA', { domain: 'spec' })).toEqual(['spec.pool']);
  });

  it('resolves a locale-specific word only where it lives', () => {
    expect(vocabularyLookup('piso', { domain: 'subtype.unit', locales: ['es-ES'] })).toEqual(['subtype.unit.apartment']);
    expect(vocabularyLookup('piso', { domain: 'subtype.unit', locales: ['en'] })).toEqual([]);
  });

  it('returns nothing for an unknown word', () => {
    expect(vocabularyLookup('zeppelin', { domain: 'spec' })).toEqual([]);
  });

  it('resolves a property kind from its label or a subtype word, refusing unknown ones', () => {
    expect(resolvePropertyKind('casa')).toEqual({ kind: 'house' });
    expect(resolvePropertyKind('bodega')).toEqual({ kind: 'building' });
    expect(resolvePropertyKind('Departamento')).toEqual({ kind: 'unit' });
    expect(resolvePropertyKind('zeppelin')).toEqual({ error: 'Tipo de propiedad desconocido: "zeppelin"' });
    expect(resolvePropertyKind(undefined)).toEqual({ error: 'Tipo de propiedad desconocido: ""' });
  });
});
