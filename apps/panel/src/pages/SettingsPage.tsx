import { Outlet } from 'react-router';
import { PageHeader } from '../components/page-header';
import { SettingsTabs } from '../features/settings/SettingsTabs';

export function SettingsPage() {
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Ajustes" />
      <div className="grid grid-cols-1 items-start gap-8 [&>nav]:static md:grid-cols-[13rem_minmax(0,1fr)] md:[&>nav]:sticky">
        <SettingsTabs />
        <div className="min-w-0">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
