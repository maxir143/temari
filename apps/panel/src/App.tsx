import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useParams } from 'react-router';
import { Skeleton } from './components/loading';
import { ProtectedRoute } from './components/protected-route';

const CuentaPage = lazy(() => import('./pages/CuentaPage').then((m) => ({ default: m.CuentaPage })));
const InboxPage = lazy(() => import('./pages/InboxPage').then((m) => ({ default: m.InboxPage })));
const ChatPage = lazy(() => import('./pages/ChatPage').then((m) => ({ default: m.ChatPage })));
const ImportPage = lazy(() =>
  import('./pages/ImportPage').then((m) => ({ default: m.ImportPage })),
);
const LeadPage = lazy(() => import('./pages/LeadPage').then((m) => ({ default: m.LeadPage })));
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);
const AvailabilityTab = lazy(() =>
  import('./features/settings/AvailabilityTab').then((m) => ({ default: m.AvailabilityTab })),
);
const ConnectTab = lazy(() =>
  import('./features/settings/ConnectTab').then((m) => ({ default: m.ConnectTab })),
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
const UsageTab = lazy(() =>
  import('./features/settings/UsageTab').then((m) => ({ default: m.UsageTab })),
);
const AgentTab = lazy(() =>
  import('./features/settings/AgentTab').then((m) => ({ default: m.AgentTab })),
);
const AssistantTab = lazy(() =>
  import('./features/settings/AssistantTab').then((m) => ({ default: m.AssistantTab })),
);
const BlockedRecordsTab = lazy(() =>
  import('./features/settings/BlockedRecordsTab').then((m) => ({ default: m.BlockedRecordsTab })),
);
const InventoryPage = lazy(() =>
  import('./pages/InventoryPage').then((m) => ({ default: m.InventoryPage })),
);
const PropertyPage = lazy(() =>
  import('./pages/PropertyPage').then((m) => ({ default: m.PropertyPage })),
);
const ProjectsPage = lazy(() =>
  import('./pages/ProjectsPage').then((m) => ({ default: m.ProjectsPage })),
);
const ProjectPage = lazy(() =>
  import('./pages/ProjectPage').then((m) => ({ default: m.ProjectPage })),
);
const ZonesPage = lazy(() =>
  import('./pages/ZonesPage').then((m) => ({ default: m.ZonesPage })),
);
const VocabularyPage = lazy(() =>
  import('./pages/VocabularyPage').then((m) => ({ default: m.VocabularyPage })),
);
const KnowledgeTab = lazy(() =>
  import('./features/settings/KnowledgeTab').then((m) => ({ default: m.KnowledgeTab })),
);

// Redirección para marcadores antiguos de /leads/:leadId (apps/panel/PRODUCT.md).
function LeadRedirect() {
  const { leadId } = useParams();
  return <Navigate to={`/conversaciones/${leadId}`} replace />;
}

function withLoading(element: ReactNode) {
  return (
    <Suspense
      fallback={
        <Skeleton label="Cargando…" className="space-y-4 p-6">
          <div className="h-7 w-40 bg-foreground/10" />
          <div className="h-40 w-full max-w-xl bg-foreground/10" />
        </Skeleton>
      }
    >
      {element}
    </Suspense>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/cuenta" element={withLoading(<CuentaPage />)} />
      <Route element={<ProtectedRoute />}>
        <Route path="/" element={<Navigate to="/conversaciones" replace />} />
        <Route path="/conversaciones" element={withLoading(<InboxPage />)}>
          <Route path=":leadId" element={withLoading(<LeadPage />)} />
        </Route>
        <Route path="/leads/:leadId" element={<LeadRedirect />} />
        <Route path="/chat" element={withLoading(<ChatPage />)} />
        <Route path="/importaciones" element={withLoading(<ImportPage />)} />
        <Route path="/inventario" element={withLoading(<InventoryPage />)} />
        <Route path="/inventario/nueva" element={withLoading(<PropertyPage />)} />
        <Route path="/inventario/:propertyId" element={withLoading(<PropertyPage />)} />
        <Route path="/inventario/proyectos" element={withLoading(<ProjectsPage />)} />
        <Route path="/inventario/proyectos/:projectId" element={withLoading(<ProjectPage />)} />
        <Route path="/inventario/zonas" element={withLoading(<ZonesPage />)} />
        <Route path="/ajustes" element={withLoading(<SettingsPage />)}>
          <Route index element={<Navigate to="/ajustes/conectar" replace />} />
          <Route path="conectar" element={withLoading(<ConnectTab />)} />
          <Route path="claves" element={withLoading(<SecretsTab />)} />
          <Route path="agente" element={withLoading(<AgentTab />)} />
          <Route path="asistente" element={withLoading(<AssistantTab />)} />
          <Route path="disponibilidad" element={withLoading(<AvailabilityTab />)} />
          <Route path="webhooks" element={withLoading(<WebhooksTab />)} />
          <Route path="bloqueados" element={withLoading(<BlockedRecordsTab />)} />
          <Route path="cuenta" element={withLoading(<AccountTab />)} />
          <Route path="uso" element={withLoading(<UsageTab />)} />
          <Route path="vocabulario" element={withLoading(<VocabularyPage />)} />
          <Route path="conocimiento" element={withLoading(<KnowledgeTab />)} />
          <Route path="*" element={<Navigate to="/ajustes/conectar" replace />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/conversaciones" replace />} />
    </Routes>
  );
}
