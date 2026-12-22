import { NavLink } from 'react-router';
import { settingsGroupId, settingsGroups } from '../../lib/nav';
import { cn } from '../../lib/utils';

export function SettingsTabs() {
  return (
    <nav aria-label="Secciones de ajustes" className="sticky top-0 flex flex-col gap-4 self-start">
      {settingsGroups.map((group) => {
        const labelId = settingsGroupId(group.label);
        return (
          <div key={group.label} className="flex flex-col gap-1">
            <h2
              id={labelId}
              className="px-3 font-mono text-[11px] uppercase tracking-[0.06em] text-muted-foreground"
            >
              {group.label}
            </h2>
            <ul aria-labelledby={labelId} className="flex flex-col gap-0.5">
              {group.tabs.map(({ to, label }) => (
                <li key={to}>
                  <NavLink
                    to={to}
                    className={({ isActive }) => cn(
                      'block border border-transparent px-3 py-2 text-sm text-muted-foreground transition-colors duration-[120ms] ease-out hover:bg-accent hover:text-foreground',
                      isActive && 'border-hairline bg-background font-semibold text-foreground hover:bg-background',
                    )}
                  >
                    {label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}
