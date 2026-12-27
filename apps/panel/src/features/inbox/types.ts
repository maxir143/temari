import type { queries } from '@temari/contracts';
import type { z } from 'zod';

type Output<N extends keyof typeof queries> = z.output<(typeof queries)[N]['output']>;

export type LeadListItem = Output<'lead.list'>['items'][number];
export type Lead = Output<'lead.get'>;
export type LeadCall = Lead['calls'][number];
export type LeadMessage = Output<'lead.messages'>['messages'][number];
export type Conversation = Output<'lead.messages'>['conversations'][number];

export type Stage = LeadListItem['stage'];
export type AssistantState = LeadListItem['assistant_state'];
export type Attention = NonNullable<z.input<(typeof queries)['lead.list']['input']>['attention']>;
export type Tag = NonNullable<z.input<(typeof queries)['lead.list']['input']>['tag']>;

export type ListFilters = {
  attention?: Attention;
  tag?: Tag;
  stage?: Stage;
  q?: string;
};
