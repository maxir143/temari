import { AssistantAvatar } from './AssistantAvatar';

/** Right pane of the inbox when no conversation is open. */
export function InboxEmpty() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <AssistantAvatar mood="resting" className="size-10" />
      <p className="text-sm text-muted-foreground">Elige una conversación para ver los mensajes.</p>
    </div>
  );
}
