import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { command } from '../../lib/api';
import { Button } from '../../components/ui/button';
import { ConfirmDialog } from '../../components/confirm-dialog';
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
import { invalidateLead } from './keys';

type Choice = 'confirm' | 'resolve';

export function OptOutActions({ leadId, optedOut = false }: { leadId: string; optedOut?: boolean }) {
  const [choice, setChoice] = useState<Choice | null>(null);
  const [optInOpen, setOptInOpen] = useState(false);
  const [reason, setReason] = useState('');
  const optIn = useMutation({
    mutationFn: (value: string) => command('lead.opt_in', { lead_id: leadId, reason: value }),
    onSuccess: async () => {
      setOptInOpen(false);
      setReason('');
      await invalidateLead(leadId);
    },
  });

  function changeOptInOpen(open: boolean) {
    if (optIn.isPending) return;
    if (!open) {
      setReason('');
      optIn.reset();
    }
    setOptInOpen(open);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = reason.trim();
    if (value) optIn.mutate(value);
  }

  const optOut = useMutation({
    mutationFn: () => command('lead.opt_out', { lead_id: leadId }),
    onSuccess: () => invalidateLead(leadId),
  });
  const resolve = useMutation({
    mutationFn: () => command('lead.opt_out_resolve', { lead_id: leadId }),
    onSuccess: () => invalidateLead(leadId),
  });

  return (
    <>
      {optedOut && (
        <>
          <Button
            variant="outline"
            size="sm"
            disabled={optIn.isPending}
            onClick={() => changeOptInOpen(true)}
          >
            Reactivar contacto
          </Button>
          <Dialog open={optInOpen} onOpenChange={changeOptInOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Reactivar contacto</DialogTitle>
                <DialogDescription>
                  Solo si el lead pidió volver a recibir mensajes.
                </DialogDescription>
              </DialogHeader>
              <form className="space-y-3" onSubmit={(event) => submit(event)} noValidate>
                <div className="space-y-1">
                  <Label htmlFor="opt-in-reason">Motivo</Label>
                  <Textarea
                    id="opt-in-reason"
                    maxLength={500}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    aria-invalid={optIn.isError}
                    aria-describedby={optIn.isError ? 'opt-in-error' : undefined}
                  />
                </div>
                {optIn.isError && (
                  <p id="opt-in-error" role="alert" className="text-xs text-destructive">
                    No se pudo reactivar el contacto.
                  </p>
                )}
                <DialogFooter>
                  <Button type="button" variant="outline" onClick={() => changeOptInOpen(false)}>
                    Cancelar
                  </Button>
                  <Button type="submit" disabled={!reason.trim() || optIn.isPending}>
                    {optIn.isPending ? 'Reactivando…' : 'Reactivar'}
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        </>
      )}
      {!optedOut && (
        <div className="flex flex-wrap gap-2">
          <Button variant="destructive" size="sm" onClick={() => setChoice('confirm')}>
            Confirmar baja
          </Button>
          <Button variant="outline" size="sm" onClick={() => setChoice('resolve')}>
            No era baja
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={choice === 'confirm'}
        onOpenChange={(open) => { if (!open) setChoice(null); }}
        title="Confirmar baja"
        description="Este lead no recibirá más mensajes."
        confirmLabel="Confirmar baja"
        destructive
        onConfirm={() => optOut.mutate()}
      />
      <ConfirmDialog
        open={choice === 'resolve'}
        onOpenChange={(open) => { if (!open) setChoice(null); }}
        title="No era baja"
        description="Se cerrará el aviso de baja y el asistente podrá seguir."
        confirmLabel="No era baja"
        onConfirm={() => resolve.mutate()}
      />
      {!optedOut && (optOut.isError || resolve.isError) && (
        <p role="alert" className="text-xs text-destructive">No se pudo actualizar la baja.</p>
      )}
    </>
  );
}
