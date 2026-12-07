import { useMutation } from '@tanstack/react-query';
import { command } from '../../lib/api';
import { Button } from '../../components/ui/button';
import { AssistantAvatar } from './AssistantAvatar';
import { invalidateLead } from './keys';
import type { Lead } from './types';

export function AssistantControls({ lead }: { lead: Lead }) {
  const handoff = useMutation({
    mutationFn: () => command('lead.handoff', {
      lead_id: lead.id,
      reason: 'Tomado por un agente desde el panel',
    }),
    onSuccess: () => invalidateLead(lead.id),
  });
  const resume = useMutation({
    mutationFn: () => command('lead.assistant_resume', { lead_id: lead.id }),
    onSuccess: () => invalidateLead(lead.id),
  });

  if (lead.assistant_state === 'opted_out') return null;

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <AssistantAvatar
          mood={lead.assistant_state === 'active' ? 'ready' : 'resting'}
          className="size-5"
        />
        {lead.assistant_state === 'active' && (
          <Button disabled={handoff.isPending} onClick={() => handoff.mutate()}>
            {handoff.isPending ? 'Tomando control…' : 'Tomar control'}
          </Button>
        )}
        {(lead.assistant_state === 'handoff' || lead.assistant_state === 'paused') && (
          <Button
            variant="outline"
            disabled={resume.isPending}
            onClick={() => resume.mutate()}
          >
            {resume.isPending ? 'Reactivando…' : 'Reactivar asistente'}
          </Button>
        )}
      </div>
      {(handoff.isError || resume.isError) && (
        <p role="alert" className="text-xs text-destructive">No se pudo actualizar el asistente.</p>
      )}
    </div>
  );
}
