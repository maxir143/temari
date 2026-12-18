import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Textarea } from '../../components/ui/textarea';
import { command } from '../../lib/api';
import { knowledgeErrorMessage } from './errors';
import { fetchKnowledge, friendlyError, settingsKeys } from './keys';

type Draft = { noteId: string | null; title: string; body: string };

const emptyDraft: Draft = { noteId: null, title: '', body: '' };

export function KnowledgeTab() {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ note_id: string; title: string } | null>(null);

  const knowledge = useInfiniteQuery({
    queryKey: settingsKeys.knowledge,
    queryFn: ({ pageParam }) => fetchKnowledge(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
  });
  const notes = knowledge.data?.pages.flatMap((page) => page.notes) ?? [];

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: settingsKeys.knowledge });

  const save = useMutation({
    mutationFn: (input: Draft) =>
      command('knowledge.upsert', {
        ...(input.noteId ? { note_id: input.noteId } : {}),
        title: input.title.trim(),
        body: input.body.trim(),
      }),
    onSuccess: () => {
      setDraft(null);
      return invalidate();
    },
  });

  const remove = useMutation({
    mutationFn: (noteId: string) => command('knowledge.delete', { note_id: noteId }),
    onSuccess: () => {
      setDeleteTarget(null);
      return invalidate();
    },
  });

  const openCreate = () => {
    save.reset();
    setDraft(emptyDraft);
  };

  const openEdit = (note: { note_id: string; title: string; body: string }) => {
    save.reset();
    setDraft({ noteId: note.note_id, title: note.title, body: note.body });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    save.mutate(draft);
  };

  if (knowledge.isPending) return <div aria-busy="true" className="h-48 animate-pulse bg-muted" />;

  const loadError = knowledge.error
    ? friendlyError(knowledge.error, 'No pudimos cargar tus notas.')
    : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          El asistente lee estas notas para responder preguntas sobre zonas, proceso de compra,
          créditos y gastos.
        </p>
        {!draft && <Button size="sm" onClick={openCreate}>Agregar nota</Button>}
      </div>

      {draft && (
        <form className="space-y-3 border border-border p-4" onSubmit={submit} noValidate>
          <h2 className="text-sm font-semibold">
            {draft.noteId ? 'Editar nota' : 'Nueva nota'}
          </h2>
          <div className="grid gap-1.5">
            <Label htmlFor="knowledge-title">Título</Label>
            <Input
              id="knowledge-title"
              autoFocus
              value={draft.title}
              maxLength={120}
              required
              onChange={(event) => setDraft({ ...draft, title: event.target.value })}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="knowledge-body">Contenido</Label>
            <Textarea
              id="knowledge-body"
              value={draft.body}
              maxLength={4000}
              required
              rows={6}
              onChange={(event) => setDraft({ ...draft, body: event.target.value })}
            />
          </div>
          {save.error && (
            <p role="alert" className="text-sm text-destructive">
              {knowledgeErrorMessage(save.error, 'No pudimos guardar la nota. Inténtalo de nuevo.')}
            </p>
          )}
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={save.isPending}>
              {save.isPending ? 'Guardando…' : 'Guardar nota'}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={save.isPending}
              onClick={() => {
                save.reset();
                setDraft(null);
              }}
            >
              Cancelar
            </Button>
          </div>
        </form>
      )}

      {remove.error && (
        <p role="alert" className="text-sm text-destructive">
          {knowledgeErrorMessage(remove.error, 'No pudimos eliminar la nota. Inténtalo de nuevo.')}
        </p>
      )}

      {loadError && (
        <div role="alert" className="space-y-3 border border-border p-6 text-sm">
          <p>{loadError}</p>
          <Button variant="outline" size="sm" onClick={() => void knowledge.refetch()}>
            Reintentar
          </Button>
        </div>
      )}

      {knowledge.data && notes.length === 0 && !loadError && (
        <Card className="gap-2 py-10 text-center">
          <CardDescription>
            Aún no tienes notas. Agrega una para que el asistente responda con tus datos.
          </CardDescription>
        </Card>
      )}

      {notes.length > 0 && (
        <ul className="space-y-3" aria-label="Notas">
          {notes.map((note) => (
            <li key={note.note_id}>
              <Card className="gap-3">
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <CardTitle className="min-w-0 break-words text-sm font-semibold">
                      {note.title}
                    </CardTitle>
                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Editar nota "${note.title}"`}
                        onClick={() => openEdit(note)}
                      >
                        Editar
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Eliminar nota "${note.title}"`}
                        disabled={remove.isPending}
                        onClick={() => {
                          remove.reset();
                          setDeleteTarget({ note_id: note.note_id, title: note.title });
                        }}
                      >
                        Eliminar
                      </Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <CardDescription className="line-clamp-2 whitespace-pre-line">
                    {note.body}
                  </CardDescription>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}

      {knowledge.hasNextPage && (
        <Button
          variant="outline"
          size="sm"
          disabled={knowledge.isFetchingNextPage}
          onClick={() => void knowledge.fetchNextPage()}
        >
          {knowledge.isFetchingNextPage ? 'Cargando…' : 'Cargar más'}
        </Button>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
        title="Eliminar nota"
        description={
          deleteTarget
            ? `El asistente dejará de usar la nota "${deleteTarget.title}". Esta acción no se puede deshacer.`
            : ''
        }
        confirmLabel="Eliminar"
        destructive
        onConfirm={() => deleteTarget && remove.mutate(deleteTarget.note_id)}
      />
    </div>
  );
}
