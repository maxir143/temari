import { useMutation } from '@tanstack/react-query';
import { command } from '../../lib/api';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import { Switch } from '../../components/ui/switch';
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
  const listen = useMutation({
    mutationFn: (listening: boolean) =>
      command('conversation.listen_set', { lead_id: lead.id, listening }),
    onSuccess: () => invalidateLead(lead.id),
  });

  if (lead.assistant_state === 'opted_out') return null;

  const hasSwitch = lead.assistant_state === 'handoff';

  return (
    <div className={`flex flex-col gap-1 ${hasSwitch ? 'items-start' : 'items-end'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <AssistantAvatar
          mood={lead.assistant_state === 'active' ? 'ready' : 'resting'}
          className={hasSwitch ? 'order-last size-5' : 'size-5'}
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
      {lead.assistant_state === 'handoff' && (
        <div className="flex max-w-sm items-start gap-2 text-left">
          <Switch
            id="assistant-listening"
            className="mt-0.5"
            checked={listen.isPending ? Boolean(listen.variables) : lead.listening}
            disabled={listen.isPending}
            onCheckedChange={(checked) => listen.mutate(checked)}
            aria-describedby="assistant-listening-help"
          />
          <div className="space-y-0.5">
            <Label htmlFor="assistant-listening">Asistente escuchando</Label>
            <p id="assistant-listening-help" className="text-xs text-muted-foreground">
              Puede mover o cancelar visitas y te avisa. No conversa con el lead.
            </p>
          </div>
        </div>
      )}
      {(handoff.isError || resume.isError || listen.isError) && (
        <p role="alert" className="text-xs text-destructive">No se pudo actualizar el asistente.</p>
      )}
    </div>
  );
}
