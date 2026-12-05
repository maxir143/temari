/** 'maria.fernanda_ruiz@x.mx' -> 'Maria Fernanda Ruiz'; 'j-ortega+crm@x.mx' -> 'J Ortega'; 'e2e-login@ejemplo.test' -> 'E2e Login'. */
export function humanizeEmail(email: string): string {
  const local = email.split('@')[0]?.split('+')[0] ?? '';
  const parts = local.split(/[._/-]+/).filter(Boolean);
  if (parts.length === 0) return email;
  return parts.map((part) => part.charAt(0).toLocaleUpperCase('es') + part.slice(1)).join(' ');
}
