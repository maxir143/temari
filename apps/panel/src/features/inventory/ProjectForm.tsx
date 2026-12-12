import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Textarea } from '../../components/ui/textarea';
import { command } from '../../lib/api';
import { friendlyError } from '../settings/keys';
import { inventoryKeys } from './keys';

export type ProjectFormData = {
  id: string;
  name: string;
  description: string | null;
  developer_name: string | null;
};

/** name/description/developer_name → project.upsert (sin project_id = crear). */
export function ProjectForm({ project, onSaved }: {
  project?: ProjectFormData;
  onSaved: (result: { project_id: string; created: boolean }) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(project?.name ?? '');
  const [description, setDescription] = useState(project?.description ?? '');
  const [developerName, setDeveloperName] = useState(project?.developer_name ?? '');
  const [nameError, setNameError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () =>
      command('project.upsert', {
        name: name.trim(),
        description: description.trim() || undefined,
        developer_name: developerName.trim() || undefined,
        ...(project ? { project_id: project.id } : {}),
      }),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: inventoryKeys.list });
      await queryClient.invalidateQueries({ queryKey: inventoryKeys.projects });
      onSaved(result);
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError('El nombre es obligatorio.');
      return;
    }
    if (trimmed.length > 200) {
      setNameError('El nombre no puede pasar de 200 caracteres.');
      return;
    }
    setNameError(null);
    mutation.mutate();
  }

  return (
    <form className="space-y-4" onSubmit={submit} noValidate>
      <div className="space-y-1">
        <Label htmlFor="project-name">Nombre</Label>
        <Input
          id="project-name"
          value={name}
          placeholder="Residencial Los Álamos"
          onChange={(event) => setName(event.target.value)}
          aria-invalid={Boolean(nameError)}
          aria-describedby={nameError ? 'project-name-error' : undefined}
          maxLength={200}
        />
        {nameError && <p id="project-name-error" role="alert" className="text-sm text-destructive">{nameError}</p>}
      </div>
      <div className="space-y-1">
        <Label htmlFor="project-description">Descripción</Label>
        <Textarea
          id="project-description"
          value={description}
          placeholder="Qué es el proyecto, a quién va dirigido…"
          onChange={(event) => setDescription(event.target.value)}
          maxLength={10_000}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="project-developer">Desarrolladora</Label>
        <Input
          id="project-developer"
          value={developerName}
          placeholder="Constructora, promotora o inmobiliaria"
          onChange={(event) => setDeveloperName(event.target.value)}
          maxLength={200}
        />
      </div>
      {mutation.isError && (
        <p role="alert" className="text-sm text-destructive">
          {friendlyError(mutation.error, 'No pudimos guardar el proyecto.')}
        </p>
      )}
      {project && mutation.isSuccess && (
        <p role="status" className="text-sm text-muted-foreground">Guardado.</p>
      )}
      <Button type="submit" disabled={mutation.isPending}>
        {project ? 'Guardar cambios' : 'Crear proyecto'}
      </Button>
    </form>
  );
}
