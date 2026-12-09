import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { CsvMapping, CsvTarget } from '@temari/contracts';
import { useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button';
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { command } from '../../lib/api';
import { saveMappingErrorMessage } from './errors';
import { importKeys } from './keys';

export function SaveMappingDialog({
  target,
  mapping,
  suggestedName,
  onCancel,
  onSaved,
}: {
  target: CsvTarget;
  mapping: CsvMapping;
  suggestedName: string;
  onCancel: () => void;
  onSaved: (name: string) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(suggestedName);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (value: string) => command('csv_mapping.save', { target, name: value, mapping }),
    gcTime: 0,
    onSuccess: async (_result, value) => {
      await queryClient.invalidateQueries({ queryKey: importKeys.mappings });
      onSaved(value);
    },
    onError: (cause) => setError(saveMappingErrorMessage(cause)),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = name.trim();
    if (!value) {
      setError('Escribe un nombre para el mapeo.');
      return;
    }
    setError(null);
    save.mutate(value);
  }

  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Guardar mapeo</DialogTitle>
        <DialogDescription>
          Guarda estas columnas para reutilizarlas en tu próxima importación de{' '}
          {target === 'lead' ? 'leads' : 'propiedades'}.
        </DialogDescription>
      </DialogHeader>
      <form className="space-y-4" onSubmit={submit} noValidate>
        <div className="space-y-1">
          <Label htmlFor="csv-mapping-name">Nombre del mapeo</Label>
          <Input
            id="csv-mapping-name"
            value={name}
            placeholder="Portal de propiedades"
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'csv-mapping-error' : undefined}
          />
        </div>
        {error && <p id="csv-mapping-error" role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={save.isPending}>Cancelar</Button>
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? 'Guardando…' : 'Guardar mapeo'}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
