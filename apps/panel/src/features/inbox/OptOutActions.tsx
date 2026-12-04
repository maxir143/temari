import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { command } from '../../lib/api';
import { Button } from '../../components/ui/button';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { invalidateLead } from './keys';

type Choice = 'confirm' | 'resolve';

export function OptOutActions({ leadId }: { leadId: string }) {
  const [choice, setChoice] = useState<Choice | null>(null);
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
      <div className="flex flex-wrap gap-2">
        <Button variant="destructive" size="sm" onClick={() => setChoice('confirm')}>
          Confirmar baja
        </Button>
        <Button variant="outline" size="sm" onClick={() => setChoice('resolve')}>
          No era baja
        </Button>
      </div>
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
      {(optOut.isError || resolve.isError) && (
        <p role="alert" className="text-xs text-destructive">No se pudo actualizar la baja.</p>
      )}
    </>
  );
}
