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
      { to: '/ajustes/conectar', label: 'Conectar' },
      { to: '/ajustes/claves', label: 'Claves y modelos' },
      { to: '/ajustes/agente', label: 'Agente' },
      { to: '/ajustes/asistente', label: 'Asistente' },
      { to: '/ajustes/disponibilidad', label: 'Disponibilidad' },
      { to: '/ajustes/webhooks', label: 'Webhooks' },
      { to: '/ajustes/bloqueados', label: 'Registros bloqueados' },
      { to: '/ajustes/cuenta', label: 'Cuenta' },
      { to: '/ajustes/uso', label: 'Uso' },
      { to: '/ajustes/vocabulario', label: 'Vocabulario' },
      { to: '/ajustes/conocimiento', label: 'Conocimiento' },
    ],
  },
];

// Grupos de Ajustes: única definición compartida por la nav de Ajustes y el drawer.
const ajustesChildren = navDomains.find((d) => d.to === '/ajustes')?.children ?? [];

export const settingsGroups = [
  { label: 'Conexión', items: ['Conectar', 'Claves y modelos', 'Agente', 'Webhooks'] },
  { label: 'Asistente', items: ['Asistente', 'Disponibilidad', 'Conocimiento', 'Vocabulario'] },
  { label: 'Cuenta', items: ['Cuenta', 'Uso', 'Registros bloqueados'] },
].map((group) => ({
  ...group,
  tabs: group.items.map((label) => {
    const tab = ajustesChildren.find((item) => item.label === label);
    if (!tab) throw new Error(`Unknown settings section: ${label}`);
    return tab;
  }),
}));

export function isDomainPath(domain: string, pathname: string): boolean {
  return pathname === domain || pathname.startsWith(`${domain}/`);
}
