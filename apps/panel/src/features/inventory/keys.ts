export const inventoryKeys = {
  list: ['property.list'] as const,
  projects: ['project.list'] as const,
  zones: ['zone.list'] as const,
  vocabulary: (locale: string) => ['vocabulary.get', locale] as const,
  account: ['account', 'me'] as const,
};
