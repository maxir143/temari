import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { Button } from '../components/ui/button';
import { ProjectForm } from '../features/inventory/ProjectForm';
import { friendlyError } from '../features/settings/keys';
import { useInventory, type InventoryNode } from '../features/inventory/useInventory';
import { useVocabulary } from '../features/inventory/useVocabulary';
import { query } from '../lib/api';

function MemberRow({ node, label }: { node: InventoryNode; label: (key: string) => string }) {
  return (
    <li>
      <Link
        to={`/inventario/${node.id}`}
        className="flex flex-wrap items-baseline gap-x-3 rounded px-2 py-1.5 hover:bg-card"
      >
        <span className="font-medium">{node.name}</span>
        <span className="text-xs text-muted-foreground">
          {label(`kind.${node.kind}`)}
          {node.subtype ? ` · ${label(`subtype.${node.kind}.${node.subtype}`)}` : ''}
        </span>
      </Link>
      {node.children.map((child) => (
        <MemberRow key={child.id} node={child} label={label} />
      ))}
    </li>
  );
}

export function ProjectPage() {
  const { projectId } = useParams();
  const { locale, label, isPending: vocabularyPending } = useVocabulary();
  const { groups, isPending: inventoryPending, isError: inventoryError, error, refetch } =
    useInventory({ project_id: projectId ?? '' });

  const project = useQuery({
    queryKey: ['project.get', projectId],
    enabled: Boolean(projectId),
    queryFn: () => query('project.get', { project_id: projectId! }),
  });

  const members = groups.find((group) => group.project?.id === projectId)?.roots ?? [];
  const isPending = project.isPending || inventoryPending || (vocabularyPending && !inventoryError && !project.isError);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="shrink-0 space-y-1 border-b border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="font-display text-2xl font-normal">
            {project.data?.name ?? 'Proyecto'}
          </h1>
          <Button asChild>
            <Link to={`/inventario/nueva?project_id=${projectId ?? ''}`}>Añadir propiedad</Link>
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          <Link to="/inventario/proyectos" className="text-primary underline underline-offset-4">
            Proyectos
          </Link>
          {' · '}
          <Link to="/inventario" className="text-primary underline underline-offset-4">
            Inventario
          </Link>
        </p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="max-w-xl space-y-6">
          {isPending && (
            <p role="status" className="text-sm text-muted-foreground">Cargando proyecto…</p>
          )}
          {(project.isError || inventoryError) && (
            <div className="space-y-2 text-sm">
              <p role="alert" className="text-destructive">
                {friendlyError(project.isError ? project.error : error, 'No pudimos cargar el proyecto.')}
              </p>
              <Button variant="outline" onClick={() => {
                if (project.isError) void project.refetch();
                else refetch();
              }}>
                Reintentar
              </Button>
            </div>
          )}
          {!isPending && !project.isError && !inventoryError && project.data && (
            <>
              <section>
                <h2 className="mb-2 text-base font-semibold">Datos del proyecto</h2>
                <ProjectForm
                  project={{
                    id: project.data.id,
                    name: project.data.name,
                    description: project.data.description,
                    developer_name: project.data.developer_name,
                  }}
                  onSaved={() => {
                    void project.refetch();
                  }}
                />
              </section>
              <section>
                <h2 className="mb-2 text-base font-semibold">
                  Propiedades del proyecto ({members.length})
                </h2>
                {members.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    Sin propiedades todavía. Añade la primera: será una raíz (desarrollo, edificio, casa o terreno) de este proyecto.
                  </p>
                )}
                {members.length > 0 && (
                  <ul>
                    {members.map((root) => (
                      <MemberRow key={root.id} node={root} label={label} />
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
