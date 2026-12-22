import { DEFAULT_ASSISTANT_KNOBS, PLAYBOOK_TEMPLATES, type AssistantKnobs } from '@temari/contracts';

export type AssistantProfileKey = 'default' | keyof typeof PLAYBOOK_TEMPLATES;

export type AssistantProfile = {
  key: AssistantProfileKey;
  title: string;
  description: string;
  recommended: boolean;
  goal: AssistantKnobs['goal'];
  opener: AssistantKnobs['opener'];
  offer_scope: AssistantKnobs['offer_scope'];
};

const profileCopy: Record<AssistantProfileKey, {
  title: string;
  description: string;
  recommended?: boolean;
}> = {
  default: {
    title: 'Agendar visitas',
    description: 'Saluda primero, ofrece tus inmuebles y agenda la visita.',
    recommended: true,
  },
  property_visit: {
    title: 'Visita a un inmueble',
    description: 'Habla solo del inmueble que le interesó al lead y agenda la visita.',
  },
  property_info: {
    title: 'Informar y pasar a un agente',
    description: 'Resuelve dudas de un inmueble y avisa a tu equipo.',
  },
  webchat_profile: {
    title: 'Conocer al visitante',
    description: 'Pregunta qué busca y pasa los datos a tu equipo.',
  },
};

/** Only goal, opener and offer_scope come from the profile; every other knob keeps its live value. */
export const assistantProfiles: AssistantProfile[] = (Object.keys(profileCopy) as AssistantProfileKey[]).map((key) => {
  const knobs = key === 'default' ? DEFAULT_ASSISTANT_KNOBS : PLAYBOOK_TEMPLATES[key];
  const { title, description, recommended = false } = profileCopy[key];
  return {
    key,
    title,
    description,
    recommended,
    goal: knobs.goal,
    opener: knobs.opener,
    offer_scope: knobs.offer_scope,
  };
});

export function matchingProfile(knobs: AssistantKnobs): AssistantProfile | undefined {
  return assistantProfiles.find((profile) =>
    profile.goal === knobs.goal
    && profile.opener === knobs.opener
    && profile.offer_scope === knobs.offer_scope);
}
