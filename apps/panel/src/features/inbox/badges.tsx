import { Badge } from '../../components/ui/badge';
import { assistantLabels, stageLabels } from './labels';
import type { AssistantState, Stage } from './types';

export function StageBadge({ stage }: { stage: Stage }) {
  const variant = stage === 'appointment' ? 'default' : stage === 'trash' ? 'destructive' : 'secondary';
  return <Badge variant={variant}>{stageLabels[stage]}</Badge>;
}

export function AssistantBadge({ state }: { state: AssistantState }) {
  const variant = state === 'opted_out'
    ? 'destructive'
    : state === 'handoff'
      ? 'default'
      : state === 'active'
        ? 'secondary'
        : 'outline';
  return <Badge variant={variant}>{assistantLabels[state]}</Badge>;
}
