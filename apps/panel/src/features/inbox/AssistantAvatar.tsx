export type AvatarMood = 'ready' | 'thinking' | 'success' | 'resting';

const sources: Record<AvatarMood, string> = {
  ready: '/brand/avatar-ready.svg',
  thinking: '/brand/avatar-thinking.svg',
  success: '/brand/avatar-success.svg',
  resting: '/brand/avatar-resting.svg',
};

export function AssistantAvatar({ mood, className = 'size-4' }: { mood: AvatarMood; className?: string }) {
  return <img src={sources[mood]} alt="" aria-hidden="true" className={className} />;
}
