import { NavLink } from 'react-router';
import { cn } from '../../lib/utils';

const tabs = [
  { to: '/ajustes/fuentes', label: 'Fuentes y canales' },
  { to: '/ajustes/importaciones', label: 'Importaciones' },
  { to: '/ajustes/claves', label: 'Claves y modelos' },
  { to: '/ajustes/disponibilidad', label: 'Disponibilidad' },
  { to: '/ajustes/webhooks', label: 'Webhooks' },
  { to: '/ajustes/cuenta', label: 'Cuenta' },
];

export function SettingsTabs() {
  return (
    <nav aria-label="Secciones de ajustes" className="flex gap-1 overflow-x-auto overflow-y-hidden border-b border-border">
      {tabs.map(({ to, label }) => (
        <NavLink
          key={to}
          to={to}
          className={({ isActive }) => cn(
            '-mb-px shrink-0 border-b-2 px-3 py-2 text-sm text-muted-foreground transition-colors duration-[120ms] ease-out hover:text-foreground',
            isActive
              ? 'border-brass font-semibold text-foreground'
              : 'border-transparent',
          )}
        >
          {label}
        </NavLink>
      ))}
    </nav>
  );
}
