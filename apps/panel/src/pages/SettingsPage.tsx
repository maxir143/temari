import { Outlet } from 'react-router';
import { PageHeader } from '../components/page-header';
import { SettingsTabs } from '../features/settings/SettingsTabs';

export function SettingsPage() {
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Ajustes" />
      <div className="grid grid-cols-[13rem_minmax(0,1fr)] items-start gap-8">
        <SettingsTabs />
        <div className="min-w-0">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
