import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router';
import { isDomainPath, navDomains } from '../lib/nav';
import { cn } from '../lib/utils';

// Drawer de navegación: lista los dominios principales y despliega las
// subrutas (carpeta) solo del dominio activo.
export function NavDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { pathname } = useLocation();
  const panelRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Se ejecuta solo al abrir/cerrar: el foco entra al abrir y vuelve al
  // disparador (botón del menú) al cerrar.
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (!panel) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    panel.querySelector<HTMLElement>('button, a')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      // Atrapar Tab dentro del drawer: aria-modal no evita que el foco salga.
      if (e.key !== 'Tab') return;
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>('button, a[href]'),
      ).filter((el) => !(el instanceof HTMLButtonElement && el.disabled));
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const next = e.shiftKey
        ? (document.activeElement === first ? last : null)
        : (document.activeElement === last ? first : null);
      if (next) {
        e.preventDefault();
        next.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      previouslyFocused?.focus();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-foreground/40" onClick={onClose} aria-hidden="true" />
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Navegación"
        className="absolute inset-y-0 right-0 flex w-72 max-w-[85vw] flex-col overflow-y-auto border-l border-border bg-background shadow-lg"
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <span className="font-display text-lg font-bold">Navegación</span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar menú"
            className="rounded p-1 text-muted-foreground transition-colors hover:text-foreground"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
        <nav className="flex flex-col p-2">
          {navDomains.map((domain) => {
            const active = isDomainPath(domain.to, pathname);
            const Icon = domain.icon;
            const Chevron = active ? ChevronDown : ChevronRight;
            return (
              <div key={domain.to}>
                <Link
                  to={domain.to}
                  onClick={onClose}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'flex items-center gap-2 rounded px-3 py-2 text-sm transition-colors duration-[120ms] ease-out',
                    active
                      ? 'font-semibold text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <Icon className="size-4 shrink-0" aria-hidden="true" />
                  {domain.label}
                  {domain.children && (
                    <Chevron className="ml-auto size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  )}
                </Link>
                {active && domain.children && (
                  <ul className="ml-6 border-l border-border pb-1">
                    {domain.children.map((child) => (
                      <li key={child.to}>
                        <Link
                          to={child.to}
                          onClick={onClose}
                          aria-current={pathname === child.to ? 'page' : undefined}
                          className={cn(
                            'block px-3 py-1.5 text-sm transition-colors duration-[120ms] ease-out',
                            pathname === child.to
                              ? 'font-semibold text-foreground'
                              : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          {child.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </nav>
      </aside>
    </div>
  );
}
