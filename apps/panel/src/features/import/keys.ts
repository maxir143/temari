export const importKeys = {
  files: ['import', 'files'] as const,
  file: (id: string) => ['import', 'file', id] as const,
  preview: (key: string) => ['import', 'preview', key] as const,
};
