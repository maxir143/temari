import type { KeyboardEvent } from 'react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';

export type SecretItem = {
  secret_id: string;
  provider: string;
  label: string;
  last4: string;
  version: number;
  metadata: Record<string, string | number | boolean>;
  created_at: string;
  rotated_at: string;
  in_use: boolean;
};

export type SlotItem = {
  slot: 'chat' | 'images' | 'audio' | 'transcripts';
  secret_id: string | null;
  provider: string | null;
  model_id: string | null;
  secret_label: string | null;
  last4: string | null;
};

type User = { slot: SlotItem['slot']; title: string };

export type SecretKeyRowProps = {
  secret: SecretItem;
  editing: boolean;
  rotatingValue: string;
  users: User[];
  blocked: boolean;
  noteId: string;
  rotatingPending: boolean;
  removingPending: boolean;
  onStartRotate: () => void;
  onValueChange: (value: string) => void;
  onRotateKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onRotate: () => void;
  onCancelRotate: () => void;
  onRemove: () => void;
  onFocusSlot: (slot: SlotItem['slot']) => void;
};

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium' }).format(new Date(value));
}

function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' })
    .format(new Date(value));
}

export function invalidKey(value: string): boolean {
  return value.trim().length < 8 || /\s/.test(value.trim());
}

export function SecretKeyRow({
  secret,
  editing,
  rotatingValue,
  users,
  blocked,
  noteId,
  rotatingPending,
  removingPending,
  onStartRotate,
  onValueChange,
  onRotateKeyDown,
  onRotate,
  onCancelRotate,
  onRemove,
  onFocusSlot,
}: SecretKeyRowProps) {
  return (
    <li
      className="grid grid-cols-[12rem_minmax(0,1fr)_12.5rem] items-center gap-x-2 gap-y-1 border-b border-border py-3 last:border-b-0"
    >
      <span className="truncate text-sm font-semibold" title={secret.label}>
        {secret.label}
      </span>
      {editing ? (
        <Input
          autoFocus
          type="password"
          className="font-mono text-xs"
          value={rotatingValue}
          placeholder="Pega la nueva clave"
          aria-label={`Nueva clave para ${secret.label}`}
          onChange={(event) => onValueChange(event.target.value)}
          onKeyDown={onRotateKeyDown}
        />
      ) : (
        <button
          type="button"
          className="h-8 w-full cursor-text border border-border bg-card px-2.5 text-left font-mono text-xs hover:border-input"
          aria-label={`Rotar clave ${secret.label}, termina en ${secret.last4}`}
          onClick={onStartRotate}
        >
          <span aria-hidden="true" className="select-none text-muted-foreground blur-[2px]">••••••••••••</span>
          <span className="ml-1">{secret.last4}</span>
        </button>
      )}
      <div className="grid grid-cols-2 gap-2">
        {editing ? (
          <>
            <Button
              variant={invalidKey(rotatingValue) || rotatingPending ? 'outline' : 'default'}
              disabled={rotatingPending || invalidKey(rotatingValue)}
              onClick={onRotate}
            >
              Rotar
            </Button>
            <Button variant="ghost" onClick={onCancelRotate}>
              Cancelar
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onStartRotate}>
              Rotar
            </Button>
            <Button
              variant="ghost"
              disabled={removingPending || blocked}
              aria-describedby={blocked ? noteId : undefined}
              onClick={onRemove}
            >
              Quitar
            </Button>
          </>
        )}
      </div>
      <p className="col-start-2 col-span-2 flex flex-wrap items-center text-xs text-muted-foreground [&>span+span]:before:mx-2 [&>span+span]:before:content-['·']">
        <span>{secret.provider}</span>
        <span>{`v${secret.version}`}</span>
        <span title={formatDateTime(secret.created_at)}>Creada {formatDate(secret.created_at)}</span>
        {secret.rotated_at !== secret.created_at && (
          <span title={formatDateTime(secret.rotated_at)}>Rotada {formatDate(secret.rotated_at)}</span>
        )}
        {Object.entries(secret.metadata).map(([key, val]) => (
          <span key={key}>{key}: {val}</span>
        ))}
        {blocked && (
          <span id={noteId} className="text-foreground">
            En uso por {users.map((user, index) => (
              <span key={user.slot}>
                {index > 0 && ', '}
                <a
                  href={`#modelo-${user.slot}`}
                  className="underline decoration-brass underline-offset-2"
                  onClick={(event) => {
                    event.preventDefault();
                    onFocusSlot(user.slot);
                  }}
                >
                  {user.title}
                </a>
              </span>
            ))}
          </span>
        )}
      </p>
    </li>
  );
}
