import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ApiError, command } from '../../lib/api';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Label } from '../../components/ui/label';
import { Textarea } from '../../components/ui/textarea';
import { BookVisitDialog } from './BookVisitDialog';
import { invalidateLead } from './keys';
import { stageActionLabels } from './labels';
import type { Lead } from './types';

function discardErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'forbidden') return 'No tienes permiso para descartar este lead.';
    if (error.code === 'invalid_input') return 'Revisa el motivo e inténtalo de nuevo.';
  }
  return 'No se pudo descartar el lead. Inténtalo de nuevo.';
}

function reopenErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'forbidden') return 'No tienes permiso para reabrir este lead.';
    if (error.code === 'invalid_input') return 'El lead ya no se puede reabrir. Actualiza la página.';
  }
  return 'No se pudo reabrir el lead. Inténtalo de nuevo.';
}

export function LeadStageActions({ lead, hasUpcoming }: { lead: Lead; hasUpcoming: boolean }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const discard = useMutation({
    mutationFn: () => command('lead.trash', { lead_id: lead.id, reason: reason.trim() }),
    onSuccess: async () => {
      setOpen(false);
      setReason('');
      await invalidateLead(lead.id);
    },
  });
  const reopen = useMutation({
    mutationFn: () => command('lead.reopen', { lead_id: lead.id }),
    onSuccess: () => invalidateLead(lead.id),
  });

  if (lead.stage === 'trash' || lead.stage === 'discarded') {
    return (
      <div className="flex flex-col items-end gap-1">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="text-sm text-muted-foreground">{stageActionLabels.trashed}</span>
          <Button
            variant="outline"
            size="sm"
            disabled={reopen.isPending}
            onClick={() => reopen.mutate()}
          >
            {reopen.isPending ? 'Reabriendo…' : stageActionLabels.reopen}
          </Button>
        </div>
        {reopen.isError && (
          <p role="alert" className="text-xs text-destructive">{reopenErrorMessage(reopen.error)}</p>
        )}
      </div>
    );
  }

  const trimmedReason = reason.trim();
  const errorMessage = reasonError ?? (discard.isError ? discardErrorMessage(discard.error) : null);

  function onOpenChange(next: boolean) {
    if (discard.isPending) return;
    if (!next) {
      setReason('');
      setReasonError(null);
    }
    discard.reset();
    setOpen(next);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!trimmedReason) {
      setReasonError('Escribe un motivo para descartar el lead.');
      return;
    }
    discard.mutate();
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!hasUpcoming && (
          <BookVisitDialog leadId={lead.id} anchorPropertyId={lead.anchor_property_id} />
        )}
        <Button
          variant="outline"
          size="sm"
          className="border-destructive text-destructive hover:text-destructive"
          onClick={() => onOpenChange(true)}
        >
          {stageActionLabels.discard}
        </Button>
      </div>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{stageActionLabels.discard}</DialogTitle>
            <DialogDescription>
              El lead dejará de recibir mensajes automáticos. Podrás reabrirlo después.
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={submit} noValidate>
            <div className="space-y-1">
              <Label htmlFor="discard-reason">Motivo (obligatorio)</Label>
              <Textarea
                id="discard-reason"
                value={reason}
                maxLength={500}
                placeholder="¿Por qué descartas este lead?"
                onChange={(event) => {
                  setReason(event.target.value);
                  setReasonError(null);
                }}
                aria-invalid={errorMessage ? true : undefined}
                aria-describedby={errorMessage ? 'discard-error' : undefined}
              />
              <div className="flex items-start justify-between gap-3">
                {errorMessage ? (
                  <p id="discard-error" role="alert" className="text-sm text-destructive">
                    {errorMessage}
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">Explica por qué lo descartas.</p>
                )}
                <p className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                  {reason.length}/500
                </p>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={discard.isPending}
              >
                {discard.isPending ? 'Descartando…' : 'Descartar'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
