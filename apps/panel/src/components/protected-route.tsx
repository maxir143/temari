import { useQuery } from '@tanstack/react-query';
import { LogOut, Menu } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, Navigate, Outlet, useLocation } from 'react-router';
import { ApiError, query } from '../lib/api';
import { humanizeEmail } from '../lib/humanize-email';
import { isDomainPath, navDomains } from '../lib/nav';
import { cn } from '../lib/utils';
import { useLogout } from '../lib/useLogout';
import { NavDrawer } from './nav-drawer';
import { Button } from './ui/button';

function NavItems({ label }: { label: string }) {
  const { pathname } = useLocation();
  return (
    <nav aria-label={label} className="flex gap-1">
      {navDomains.map(({ to, label, icon: Icon }) => {
        const active = isDomainPath(to, pathname);
        return (
          <Link
            key={to}
            to={to}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground transition-colors duration-[120ms] ease-out hover:bg-background hover:text-foreground',
              active && 'border border-hairline bg-background font-semibold text-foreground',
            )}
          >
            <Icon className="size-4 shrink-0" aria-hidden="true" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

function AccountActions({ accountName, email }: { accountName: string; email: string | null }) {
  const { logout, pending } = useLogout();

  return (
    <div className="ml-auto hidden min-w-0 items-center gap-2 sm:gap-4 xl:flex">
      <span className="hidden min-w-0 max-w-52 truncate text-sm text-muted-foreground sm:block" title={accountName}>
        {accountName}
      </span>
      <span className="hidden h-5 w-px shrink-0 bg-border sm:block" aria-hidden="true" />
      {email ? (
        <span className="hidden min-w-0 max-w-48 truncate text-sm font-semibold text-foreground sm:block" title={email}>
          {humanizeEmail(email)}
        </span>
      ) : (
        <span className="hidden min-w-0 max-w-48 truncate text-sm font-semibold text-foreground sm:block">Mi cuenta</span>
      )}
      <Button
        variant="outline"
        size="sm"
        className="shrink-0"
        aria-label="Cerrar sesión"
        disabled={pending}
        onClick={() => void logout()}
      >
        <LogOut aria-hidden="true" />
        <span className="hidden sm:inline">Cerrar sesión</span>
      </Button>
    </div>
  );
}

function LoadingShell() {
  return (
    <div role="status" aria-busy="true" className="flex h-screen flex-col">
      <span className="sr-only">Cargando…</span>
      <div aria-hidden="true" className="flex h-14 shrink-0 items-center gap-6 border-b border-hairline px-6">
        <div className="h-6 w-24 animate-pulse bg-foreground/10" />
        <div className="h-6 w-40 animate-pulse bg-foreground/10" />
      </div>
      <div aria-hidden="true" className="flex-1 p-6">
        <div className="h-7 w-40 animate-pulse bg-foreground/10" />
        <div className="mt-6 h-40 w-full max-w-xl animate-pulse bg-foreground/10" />
      </div>
    </div>
  );
}

function ErrorShell({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="text-center">
        <p className="text-sm text-muted-foreground">No pudimos cargar tu cuenta.</p>
        <Button className="mt-4" variant="outline" onClick={onRetry}>
          Reintentar
        </Button>
      </div>
    </div>
  );
}

function Shell({ accountName, email, children }: { accountName: string; email: string | null; children: ReactNode }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  return (
    <div className="flex h-screen flex-col">
      <header className="flex h-14 min-w-0 shrink-0 items-center gap-3 border-b border-foreground bg-background px-4 sm:gap-6 sm:px-6">
        <Link
          to="/conversaciones"
          className="inline-flex shrink-0 items-center gap-2 font-display text-2xl font-extrabold tracking-[-0.02em]"
        >
          <img src="/brand/avatar-ready.svg" alt="" aria-hidden="true" className="size-7" />
          Temari
        </Link>
        <div className="hidden min-w-0 shrink-0 xl:block">
          <NavItems label="Navegación principal" />
        </div>
        <AccountActions accountName={accountName} email={email} />
        <Button
          variant="ghost"
          size="icon"
          className="ml-auto shrink-0 xl:hidden"
          aria-label="Abrir navegación"
          title="Abrir navegación"
          onClick={() => setDrawerOpen(true)}
        >
          <Menu aria-hidden="true" />
        </Button>
      </header>
      <NavDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} />
      <main className="min-h-0 flex-1 overflow-y-auto p-6">{children}</main>
    </div>
  );
}

export function ProtectedRoute() {
  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: ['account', 'me'],
    queryFn: () => query('account.me', {}),
  });

  if (isPending) return <LoadingShell />;
  if (isError) {
    if (error instanceof ApiError && error.status === 401) return <Navigate to="/login" replace />;
    return <ErrorShell onRetry={() => void refetch()} />;
  }

  return (
    <Shell accountName={data.account.name} email={data.user?.email ?? null}>
      <Outlet />
    </Shell>
  );
}
