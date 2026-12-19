import { useState } from 'react';
import { ChevronRight, Plus } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { Skeleton } from '../components/loading';
import { PageHeader } from '../components/page-header';
import { Button } from '../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../components/ui/dialog';
import { ProjectForm } from '../features/inventory/ProjectForm';
import { friendlyError } from '../features/settings/keys';
import { useInventory } from '../features/inventory/useInventory';

export function ProjectsPage() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const { groups, projects, isPending, isError, error, refetch } = useInventory({});

  const close = () => setOpen(false);

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-6xl flex-col bg-background">
      <PageHeader
        title="Proyectos"
        actions={
          <Button onClick={() => setOpen(true)}>
            <Plus aria-hidden />
            Nuevo proyecto
          </Button>
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {isPending && (
          <Skeleton label="Cargando proyectos…" className="space-y-3 p-4">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <div className="h-5 w-48 bg-foreground/10" />
                <div className="h-4 w-24 bg-foreground/10" />
                <div className="h-4 w-20 bg-foreground/10" />
              </div>
            ))}
          </Skeleton>
        )}
        {isError && (
          <div className="space-y-2 p-4 text-center">
            <p className="text-sm text-muted-foreground">{friendlyError(error, 'No pudimos cargar los proyectos.')}</p>
            <Button variant="outline" onClick={refetch}>Reintentar</Button>
          </div>
        )}
        {!isPending && !isError && projects.length === 0 && (
          <p className="p-4 text-sm text-muted-foreground">
            Aún no tienes proyectos. Crea el primero con «Nuevo proyecto».
          </p>
        )}
        {!isPending && !isError && projects.length > 0 && (
          <ul>
            {projects.map((project) => (
              <li key={project.id}>
                <Link
                  to={`/inventario/proyectos/${project.id}`}
                  className="group flex flex-wrap items-baseline gap-x-3 rounded px-2 py-1.5 hover:bg-card"
                >
                  <span className="font-medium decoration-brass underline-offset-4 group-hover:underline">{project.name}</span>
                  {project.developer_name && (
                    <span className="text-xs text-muted-foreground">{project.developer_name}</span>
                  )}
                  <span className="text-xs text-muted-foreground">
                    {groups.find((group) => group.project?.id === project.id)?.roots.length ?? 0} propiedades
                  </span>
                  <ChevronRight
                    aria-hidden="true"
                    className="ml-auto size-4 shrink-0 self-center text-muted-foreground"
                  />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Nuevo proyecto</DialogTitle>
            <DialogDescription>
              Agrupa tus desarrollos, edificios, casas o terrenos bajo un mismo proyecto comercial.
            </DialogDescription>
          </DialogHeader>
          <ProjectForm
            onSaved={(result) => {
              close();
              void navigate(`/inventario/proyectos/${result.project_id}`);
            }}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}
