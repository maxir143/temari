import { Check } from 'lucide-react';
import { useRef } from 'react';
import { cn } from '../../lib/utils';
import type { AssistantProfile } from './assistantProfiles';

/** Radiogroup of preset cards: roving tabindex + arrow keys, name/detail split at " — ". */
export function PresetRadioGroup({
  label,
  options,
  value,
  onChange,
  labels,
  disabled,
}: {
  label: string;
  options: readonly string[];
  value: string;
  onChange: (value: string) => void;
  labels: Record<string, string>;
  disabled: boolean;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (index: number, delta: number) => {
    const next = (index + delta + options.length) % options.length;
    const option = options[next];
    if (!option) return;
    onChange(option);
    refs.current[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className="grid gap-2 sm:grid-cols-3">
      {options.map((option, index) => {
        const [name, detail] = (labels[option] ?? option).split(' — ');
        const selected = value === option;
        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            tabIndex={disabled ? -1 : selected ? 0 : -1}
            ref={(el) => { refs.current[index] = el; }}
            onClick={() => onChange(option)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); move(index, -1); }
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); move(index, 1); }
            }}
            className={cn(
              'border px-3 py-2 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50',
              selected ? 'border-foreground bg-card' : 'border-hairline hover:border-muted-foreground',
            )}
          >
            <span className="flex items-center gap-1.5 font-medium">
              {name}
              {selected && <Check aria-hidden="true" className="size-3.5 shrink-0" />}
            </span>
            {detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Ready-made profile cards: roving tabindex + arrow keys, same tile look as presets. */
export function ProfileRadioGroup({
  profiles,
  value,
  onChange,
  disabled,
}: {
  profiles: AssistantProfile[];
  value: AssistantProfile | undefined;
  onChange: (profile: AssistantProfile) => void;
  disabled: boolean;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const selectedIndex = profiles.findIndex((profile) => profile.key === value?.key);
  const move = (index: number, delta: number) => {
    const next = (index + delta + profiles.length) % profiles.length;
    const profile = profiles[next];
    if (!profile) return;
    onChange(profile);
    refs.current[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label="Perfil" className="grid gap-2 sm:grid-cols-2">
      {profiles.map((profile, index) => {
        const selected = profile.key === value?.key;
        const tabIndex = selectedIndex === -1 ? (index === 0 ? 0 : -1) : (selected ? 0 : -1);
        return (
          <button
            key={profile.key}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            tabIndex={disabled ? -1 : tabIndex}
            ref={(el) => { refs.current[index] = el; }}
            onClick={() => onChange(profile)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); move(index, -1); }
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); move(index, 1); }
            }}
            className={cn(
              'border px-3 py-2 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50',
              selected ? 'border-foreground bg-card' : 'border-hairline hover:border-muted-foreground',
            )}
          >
            <span className="flex items-center gap-1.5 font-medium">
              {profile.title}
              {selected && <Check aria-hidden="true" className="size-3.5 shrink-0" />}
              {profile.recommended && (
                <span className="ml-auto font-mono text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
                  Recomendado
                </span>
              )}
            </span>
            <span className="block text-xs text-muted-foreground">{profile.description}</span>
          </button>
        );
      })}
    </div>
  );
}
