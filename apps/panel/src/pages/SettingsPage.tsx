import { Outlet } from 'react-router';
import { SettingsTabs } from '../features/settings/SettingsTabs';

export function SettingsPage() {
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight">Ajustes</h1>
        <p className="text-sm text-muted-foreground">
          Conecta tus fuentes, configura la clave del asistente, define tu disponibilidad y recibe eventos.
        </p>
      </div>
      <SettingsTabs />
      <Outlet />
    </div>
  );
}
