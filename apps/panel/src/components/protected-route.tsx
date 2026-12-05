import { useQuery } from '@tanstack/react-query';
import { ChevronsUpDown, Inbox, LogOut, Settings2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { NavLink, Navigate, Outlet, useNavigate } from 'react-router';
import { ApiError, command, query } from '../lib/api';
import { queryClient } from '../lib/query';
import { cn } from '../lib/utils';
import { Button } from './ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';

const links = [
  { to: '/', label: 'Bandeja', icon: Inbox, end: true },
  { to: '/ajustes', label: 'Ajustes', icon: Settings2, end: false },
];

function NavItems({ compact = false, label }: { compact?: boolean; label: string }) {
  return (
    <nav aria-label={label} className={cn('flex gap-1', compact ? 'flex-row' : 'flex-col')}>
      {links.map(({ to, label, icon: Icon, end }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          className={({ isActive }) =>
            cn(
              'flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground transition-colors duration-[120ms] ease-out hover:bg-background hover:text-foreground',
              isActive && 'border border-border bg-background font-semibold text-foreground',
            )
          }
        >
          <Icon className="size-4 shrink-0" aria-hidden="true" />
          {label}
        </NavLink>
      ))}
    </nav>
  );
}

function UserMenu({ email }: { email: string | null }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  async function logout() {
    setBusy(true);
    try {
      await command('auth.logout', {});
    } catch {
      // An expired session is already logged out on the server.
    } finally {
      await queryClient.clear();
      navigate('/login', { replace: true });
    }
  }

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="gap-2 px-2">
          <span className="flex size-7 shrink-0 items-center justify-center bg-secondary text-xs font-semibold">
            {(email ?? 'T').slice(0, 1).toUpperCase()}
          </span>
          <span className="max-w-40 truncate">{email ?? 'Mi cuenta'}</span>
          <ChevronsUpDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
          <span className="sr-only">Menú de usuario</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="truncate">{email ?? 'Mi cuenta'}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={busy} onSelect={() => void logout()}>
          <LogOut aria-hidden="true" />
          Cerrar sesión
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LoadingShell() {
  return (
    <div className="flex min-h-screen" aria-busy="true" aria-label="Cargando">
      <div className="hidden w-60 shrink-0 border-r border-border bg-card p-4 md:block">
        <div className="h-6 w-24 animate-pulse bg-muted" />
        <div className="mt-8 space-y-3">
          <div className="h-9 w-full animate-pulse bg-muted" />
          <div className="h-9 w-full animate-pulse bg-muted" />
        </div>
      </div>
      <div className="flex-1 p-6">
        <div className="h-7 w-40 animate-pulse bg-muted" />
        <div className="mt-6 h-40 w-full max-w-xl animate-pulse bg-muted" />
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
  return (
    <div className="min-h-screen">
      <header className="border-b border-foreground bg-background md:hidden">
        <div className="flex h-14 items-center justify-between px-4">
          <span className="font-display text-2xl font-normal tracking-[0.02em]">Temari</span>
          <UserMenu email={email} />
        </div>
        <div className="px-2 pb-2">
          <NavItems compact label="Navegación móvil" />
        </div>
      </header>
      <div className="flex min-h-screen flex-col md:h-screen md:flex-row">
        <aside className="hidden w-60 shrink-0 flex-col border-r border-border bg-card px-3 py-4 md:flex">
          <div className="px-3 pb-6 font-display text-2xl font-normal tracking-[0.02em]">Temari</div>
          <NavItems label="Navegación lateral" />
          <div className="mt-auto px-3 pt-4 text-xs text-muted-foreground" title={accountName}>
            <span className="block truncate">{accountName}</span>
          </div>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="hidden h-14 shrink-0 items-center justify-between border-b border-foreground bg-background px-6 md:flex">
            <NavItems compact label="Navegación principal" />
            <div className="flex items-center gap-3">
              <span className="max-w-52 truncate text-sm text-muted-foreground" title={accountName}>
                {accountName}
              </span>
              <UserMenu email={email} />
            </div>
          </header>
          <main className="min-h-0 flex-1 p-4 md:overflow-y-auto md:p-6">{children}</main>
        </div>
      </div>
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
