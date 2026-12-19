import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Plus } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { Skeleton } from '../components/loading';
import { PageHeader } from '../components/page-header';
import { Button } from '../components/ui/button';
import { ProjectForm } from '../features/inventory/ProjectForm';
import { friendlyError } from '../features/settings/keys';
import { useInventory, type InventoryNode } from '../features/inventory/useInventory';
import { useVocabulary } from '../features/inventory/useVocabulary';
import { query } from '../lib/api';

const cap = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function MemberRow({ node, label }: { node: InventoryNode; label: (key: string) => string }) {
  return (
    <li>
      <Link
        to={`/inventario/${node.id}`}
        className="flex flex-wrap items-baseline gap-x-3 rounded px-2 py-1.5 hover:bg-card"
      >
        <span className="font-medium">{node.name}</span>
        <span className="text-xs text-muted-foreground">
          {cap(label(`kind.${node.kind}`))}
          {node.subtype ? ` · ${cap(label(`subtype.${node.kind}.${node.subtype}`))}` : ''}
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
    <div className="mx-auto flex h-full min-h-0 w-full max-w-6xl flex-col bg-background">
      <PageHeader
        title={project.data?.name ?? 'Proyecto'}
        description={
          <span className="flex flex-wrap items-center gap-2 text-sm">
            <Link to="/inventario" className="text-primary underline underline-offset-4">
              Inventario
            </Link>
            <ChevronRight aria-hidden="true" className="size-3 text-muted-foreground" />
            <Link to="/inventario/proyectos" className="text-primary underline underline-offset-4">
              Proyectos
            </Link>
            <ChevronRight aria-hidden="true" className="size-3 text-muted-foreground" />
            <span aria-current="page" className="text-muted-foreground">
              {project.data?.name ?? 'Proyecto'}
            </span>
          </span>
        }
        actions={
          <Button asChild>
            <Link to={`/inventario/nueva?project_id=${projectId ?? ''}`}>
              <Plus aria-hidden />
              Nueva propiedad
            </Link>
          </Button>
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mx-auto max-w-6xl space-y-6">
          {isPending && (
            <Skeleton label="Cargando proyecto…" className="space-y-4">
              <div className="h-6 w-48 bg-foreground/10" />
              <div className="h-4 w-full bg-foreground/10" />
              <div className="h-4 w-2/3 bg-foreground/10" />
              <div className="h-24 w-full bg-foreground/10" />
            </Skeleton>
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
