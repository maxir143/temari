// Regla de rutas: cada ruta de primer nivel es un dominio (disjunto — una página
// nueva es siempre un dominio nuevo, nunca se cuelga de otro por comodidad).
// Una ruta anidada es conjunta: se anida solo si guarda relación con su padre,
// con convención tipo REST (colección + recurso: /conversaciones/:leadId,
// /ajustes/fuentes). Mantener este árbol como única fuente de navegación.
import { Inbox, MessageCircleMore, Settings2 } from 'lucide-react';

export type NavChild = { to: string; label: string };
export type NavDomain = {
  to: string;
  label: string;
  icon: typeof Inbox;
  children?: NavChild[];
};

export const navDomains: NavDomain[] = [
  { to: '/conversaciones', label: 'Conversaciones', icon: Inbox },
  { to: '/simulador', label: 'Simulador de lead', icon: MessageCircleMore },
  {
    to: '/ajustes',
    label: 'Ajustes',
    icon: Settings2,
    children: [
      { to: '/ajustes/fuentes', label: 'Fuentes y canales' },
      { to: '/ajustes/importaciones', label: 'Importaciones' },
      { to: '/ajustes/claves', label: 'Claves y modelos' },
      { to: '/ajustes/disponibilidad', label: 'Disponibilidad' },
      { to: '/ajustes/webhooks', label: 'Webhooks' },
      { to: '/ajustes/cuenta', label: 'Cuenta' },
    ],
  },
];

export function isDomainPath(domain: string, pathname: string): boolean {
  return pathname === domain || pathname.startsWith(`${domain}/`);
}
