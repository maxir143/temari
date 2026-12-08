import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useParams } from 'react-router';
import { ProtectedRoute } from './components/protected-route';

const LoginPage = lazy(() => import('./pages/LoginPage').then((m) => ({ default: m.LoginPage })));
const InboxPage = lazy(() => import('./pages/InboxPage').then((m) => ({ default: m.InboxPage })));
const LeadPage = lazy(() => import('./pages/LeadPage').then((m) => ({ default: m.LeadPage })));
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);
const SimulatorPage = lazy(() =>
  import('./pages/SimulatorPage').then((m) => ({ default: m.SimulatorPage })),
);
const SourcesTab = lazy(() =>
  import('./features/settings/SourcesTab').then((m) => ({ default: m.SourcesTab })),
);
const ImportsTab = lazy(() =>
  import('./features/settings/ImportsTab').then((m) => ({ default: m.ImportsTab })),
);
const AvailabilityTab = lazy(() =>
  import('./features/settings/AvailabilityTab').then((m) => ({ default: m.AvailabilityTab })),
);
const SecretsTab = lazy(() =>
  import('./features/settings/SecretsTab').then((m) => ({ default: m.SecretsTab })),
);
const WebhooksTab = lazy(() =>
  import('./features/settings/WebhooksTab').then((m) => ({ default: m.WebhooksTab })),
);
const AccountTab = lazy(() =>
  import('./features/settings/AccountTab').then((m) => ({ default: m.AccountTab })),
);

// Redirección para marcadores antiguos de /leads/:leadId (apps/panel/PRODUCT.md).
function LeadRedirect() {
  const { leadId } = useParams();
  return <Navigate to={`/conversaciones/${leadId}`} replace />;
}

function withLoading(element: ReactNode) {
  return (
    <Suspense fallback={<p className="p-6 text-sm text-muted-foreground">Cargando…</p>}>
      {element}
    </Suspense>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={withLoading(<LoginPage />)} />
      <Route element={<ProtectedRoute />}>
        <Route path="/" element={<Navigate to="/conversaciones" replace />} />
        <Route path="/conversaciones" element={withLoading(<InboxPage />)}>
          <Route path=":leadId" element={withLoading(<LeadPage />)} />
        </Route>
        <Route path="/leads/:leadId" element={<LeadRedirect />} />
        <Route path="/simulador" element={withLoading(<SimulatorPage />)} />
        <Route path="/ajustes" element={withLoading(<SettingsPage />)}>
          <Route index element={<Navigate to="/ajustes/fuentes" replace />} />
          <Route path="fuentes" element={withLoading(<SourcesTab />)} />
          <Route path="importaciones" element={withLoading(<ImportsTab />)} />
          <Route path="claves" element={withLoading(<SecretsTab />)} />
          <Route path="disponibilidad" element={withLoading(<AvailabilityTab />)} />
          <Route path="webhooks" element={withLoading(<WebhooksTab />)} />
          <Route path="cuenta" element={withLoading(<AccountTab />)} />
          <Route path="*" element={<Navigate to="/ajustes/fuentes" replace />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/conversaciones" replace />} />
    </Routes>
  );
}
