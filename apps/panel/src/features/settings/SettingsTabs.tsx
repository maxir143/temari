import { NavLink } from 'react-router';
import { cn } from '../../lib/utils';

const tabs = [
  { to: '/ajustes/fuentes', label: 'Fuentes y canales' },
  { to: '/ajustes/claves', label: 'Claves y modelos' },
  { to: '/ajustes/disponibilidad', label: 'Disponibilidad' },
  { to: '/ajustes/webhooks', label: 'Webhooks' },
];

export function SettingsTabs() {
  return (
    <nav aria-label="Secciones de ajustes" className="flex gap-1 overflow-x-auto border-b">
      {tabs.map(({ to, label }) => (
        <NavLink
          key={to}
          to={to}
          className={({ isActive }) => cn(
            '-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring',
            isActive
              ? 'border-primary text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          {label}
        </NavLink>
      ))}
    </nav>
  );
}
