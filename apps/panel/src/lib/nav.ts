// Regla de rutas: cada ruta de primer nivel es un dominio (disjunto — una página
// nueva es siempre un dominio nuevo, nunca se cuelga de otro por comodidad).
// Una ruta anidada es conjunta: se anida solo si guarda relación con su padre,
// con convención tipo REST (colección + recurso: /conversaciones/:leadId).
// Mantener este árbol como única fuente de navegación.
import { Building2, Inbox, MessageCircle, Settings2, Upload } from 'lucide-react';

export type NavChild = { to: string; label: string };
export type NavDomain = {
  to: string;
  label: string;
  icon: typeof Inbox;
  children?: NavChild[];
};

export const navDomains: NavDomain[] = [
  { to: '/conversaciones', label: 'Conversaciones', icon: Inbox },
  { to: '/chat', label: 'Chat de prueba', icon: MessageCircle },
  {
    to: '/inventario',
    label: 'Inventario',
    icon: Building2,
    children: [
      { to: '/inventario', label: 'Propiedades' },
      { to: '/inventario/proyectos', label: 'Proyectos' },
      { to: '/inventario/zonas', label: 'Zonas' },
    ],
  },
  { to: '/importaciones', label: 'Importaciones', icon: Upload },
  {
    to: '/ajustes',
    label: 'Ajustes',
    icon: Settings2,
    children: [
      { to: '/ajustes/inicio', label: 'Inicio' },
      { to: '/ajustes/claves', label: 'Claves y modelos' },
      { to: '/ajustes/asistente', label: 'Asistente' },
      { to: '/ajustes/disponibilidad', label: 'Disponibilidad' },
      { to: '/ajustes/conocimiento', label: 'Conocimiento' },
      { to: '/ajustes/agente', label: 'API y MCP' },
      { to: '/ajustes/webhooks', label: 'Webhooks' },
      { to: '/ajustes/cuenta', label: 'Cuenta' },
      { to: '/ajustes/uso', label: 'Uso' },
      { to: '/ajustes/bloqueados', label: 'Registros bloqueados' },
    ],
  },
];

// Grupos de Ajustes: única definición compartida por la nav de Ajustes y el drawer.
const ajustesChildren = navDomains.find((d) => d.to === '/ajustes')?.children ?? [];

export const settingsGroups = [
  { label: 'Empezar', items: ['Inicio', 'Claves y modelos'] },
  { label: 'Asistente', items: ['Asistente', 'Disponibilidad', 'Conocimiento'] },
  { label: 'Integración', items: ['API y MCP', 'Webhooks'] },
  { label: 'Cuenta', items: ['Cuenta', 'Uso', 'Registros bloqueados'] },
].map((group) => ({
  ...group,
  tabs: group.items.map((label) => {
    const tab = ajustesChildren.find((item) => item.label === label);
    if (!tab) throw new Error(`Unknown settings section: ${label}`);
    return tab;
  }),
}));

export function settingsGroupId(label: string): string {
  const slug = label
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `grupo-${slug}`;
}

export function isDomainPath(domain: string, pathname: string): boolean {
  return pathname === domain || pathname.startsWith(`${domain}/`);
}
