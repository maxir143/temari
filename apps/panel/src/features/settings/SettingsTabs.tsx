import { NavLink } from 'react-router';
import { navDomains } from '../../lib/nav';
import { cn } from '../../lib/utils';

// Las pestañas vienen de `navDomains`: una sola fuente de navegación.
const tabs = navDomains.find((d) => d.to === '/ajustes')?.children ?? [];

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
