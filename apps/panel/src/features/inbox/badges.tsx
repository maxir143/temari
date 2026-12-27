import { Badge } from '../../components/ui/badge';
import { AssistantAvatar, type AvatarMood } from './AssistantAvatar';
import { assistantLabels, stageLabels, tagLabels } from './labels';
import type { AssistantState, Lead, Stage } from './types';

export const assistantMoods: Record<AssistantState, AvatarMood> = {
  active: 'ready',
  paused: 'resting',
  handoff: 'resting',
  opted_out: 'resting',
};

export function StageBadge({ stage }: { stage: Stage }) {
  const variant = stage === 'appointment' ? 'default' : stage === 'trash' ? 'destructive' : 'secondary';
  return <Badge variant={variant}>{stageLabels[stage]}</Badge>;
}

export function TagBadge({ tag }: { tag: Lead['tags'][number] }) {
  return <Badge variant={tag === 'complaint' ? 'destructive' : 'secondary'}>{tagLabels[tag]}</Badge>;
}

export function AssistantBadge({ state }: { state: AssistantState }) {
  const variant = state === 'opted_out' ? 'destructive' : state === 'active' ? 'default' : 'outline';
  return (
    <Badge variant={variant}>
      <AssistantAvatar mood={assistantMoods[state]} className="size-3.5" />
      {assistantLabels[state]}
    </Badge>
  );
}
