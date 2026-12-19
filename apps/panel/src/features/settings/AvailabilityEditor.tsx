import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import type { availabilityList } from '@temari/contracts';
import type { z } from 'zod';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { Switch } from '../../components/ui/switch';
import { command } from '../../lib/api';
import { timezones, type CountryCode } from '../../lib/timezones';
import { saveErrorMessage } from './errors';
import { settingsKeys } from './keys';
import { endMinutes, formatMinute, startMinutes, weekdays } from './labels';

type Slot = z.output<typeof availabilityList.output>['items'][number];
type DayState = { value: number; label: string; enabled: boolean; start: number; end: number; error?: string };

const END_ERROR = 'La hora de fin debe ser posterior a la de inicio.';

function summaryTime(minute: number): string {
  if (minute === 1440) return '24:00';
  return `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, '0')}`;
}

/** Plain-language digest of the current weekly rows; display only. */
function availabilitySummary(days: DayState[]): string {
  const runs: { first: number; last: number; start: number; end: number }[] = [];
  days.forEach((day, index) => {
    if (!day.enabled || day.start >= day.end) return;
    const prev = runs.at(-1);
    if (prev && prev.last === index - 1 && prev.start === day.start && prev.end === day.end) {
      prev.last = index;
      return;
    }
    runs.push({ first: index, last: index, start: day.start, end: day.end });
  });
  const onlyRun = runs[0];
  if (!onlyRun) return 'Sin días abiertos.';
  if (runs.length === 1 && onlyRun.first === 0 && onlyRun.last === days.length - 1) {
    const { start, end } = onlyRun;
    return start === 0 && end === 1440
      ? 'Abierto todos los días, 24 h'
      : `Abierto todos los días, ${summaryTime(start)}–${summaryTime(end)}`;
  }
  return runs.map((run) => {
    const first = days[run.first]!;
    const last = days[run.last]!;
    const dayPart = run.first === run.last
      ? first.label.slice(0, 3)
      : `${first.label.slice(0, 3)}–${last.label.slice(0, 3)}`;
    const range = run.start === 0 && run.end === 1440
      ? '24 h'
      : `${summaryTime(run.start)}–${summaryTime(run.end)}`;
    return `${dayPart} ${range}`;
  }).join(', ');
}

function initialDays(items: Slot[]): DayState[] {
  return weekdays.map(({ value, label }) => {
    const saved = items.find((item) => item.weekday === value);
    return {
      value,
      label,
      enabled: Boolean(saved),
      start: saved?.start ?? 540,
      end: saved?.end ?? 1020,
    };
  });
}

export function AvailabilityEditor({
  userId,
  country,
  accountTimezone,
  items,
}: {
  userId: string;
  country: CountryCode;
  accountTimezone: string;
  items: Slot[];
}) {
  const queryClient = useQueryClient();
  const [days, setDays] = useState(() => initialDays(items));
  const [timezone, setTimezone] = useState(
    () => items.find((item) => item.user_id === userId)?.timezone ?? accountTimezone,
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const mutation = useMutation({
    mutationFn: () => command('availability.set', {
      user_id: userId,
      timezone,
      slots: days.filter((day) => day.enabled).map((day) => ({
        weekday: day.value,
        start_minute: day.start,
        end_minute: day.end,
      })),
    }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: settingsKeys.availability(userId) });
      setSaved(true);
    },
  });

  function patch(value: number, changes: Partial<DayState>) {
    setDays((current) => current.map((day) => day.value === value ? { ...day, ...changes } : day));
    setSaved(false);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const invalid = days.filter((day) => day.enabled && day.start >= day.end);
    setDays((current) => current.map((day) => (
      invalid.some((entry) => entry.value === day.value)
        ? { ...day, error: END_ERROR }
        : { ...day, error: undefined }
    )));
    setSaved(false);
    if (invalid.length > 0) {
      setFormError(END_ERROR);
      return;
    }
    setFormError(null);
    mutation.mutate();
  }

  const zones = timezones[country];
  const zoneOptions = zones.some((zone) => zone.value === timezone)
    ? zones
    : [{ value: timezone, label: timezone }, ...zones];
  const errorMessage = mutation.error
    ? saveErrorMessage(mutation.error, 'No pudimos guardar la disponibilidad. Inténtalo de nuevo.')
    : null;

  return (
    <form className="space-y-4" onSubmit={submit} noValidate>
      <div className="space-y-2">
        <Label htmlFor="availability-timezone">Zona horaria</Label>
        <Select value={timezone} onValueChange={(value) => { setTimezone(value); setSaved(false); }}>
          <SelectTrigger id="availability-timezone" className="sm:max-w-xs">
            <SelectValue placeholder="Elige tu zona horaria" />
          </SelectTrigger>
          <SelectContent>
            {zoneOptions.map((zone) => (
              <SelectItem key={zone.value} value={zone.value}>{zone.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <p className="text-sm font-medium">{availabilitySummary(days)}</p>

      <ul className="space-y-2" aria-label="Disponibilidad semanal">
        {days.map((day) => (
          <li key={day.value} className="grid gap-2 border-b border-hairline p-3 sm:grid-cols-[1fr_7rem_7rem] sm:items-center">
            <div className="flex items-center gap-2">
              <Switch
                id={`day-${day.value}`}
                checked={day.enabled}
                onCheckedChange={(checked) => patch(day.value, { enabled: checked, error: undefined })}
                aria-label={`Activar ${day.label}`}
              />
              <Label htmlFor={`day-${day.value}`}>{day.label}</Label>
            </div>
            <TimeSelect
              id={`start-${day.value}`}
              label={`Hora de inicio del ${day.label}`}
              value={day.start}
              options={startMinutes}
              disabled={!day.enabled}
              onChange={(value) => patch(day.value, { start: value })}
            />
            <TimeSelect
              id={`end-${day.value}`}
              label={`Hora de fin del ${day.label}`}
              value={day.end}
              options={endMinutes}
              disabled={!day.enabled}
              describedBy={day.error ? `end-${day.value}-error` : undefined}
              onChange={(value) => patch(day.value, { end: value })}
            />
            {day.error && (
              <p id={`end-${day.value}-error`} role="alert" className="text-sm text-destructive sm:col-span-3">
                {day.error}
              </p>
            )}
          </li>
        ))}
      </ul>

      {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
      {errorMessage && <p role="alert" className="text-sm text-destructive">{errorMessage}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? 'Guardando…' : 'Guardar'}
        </Button>
        {saved && <span role="status" className="text-sm text-green">Disponibilidad guardada.</span>}
      </div>
    </form>
  );
}

function TimeSelect({ id, label, value, options, disabled, describedBy, onChange }: {
  id: string;
  label: string;
  value: number;
  options: number[];
  disabled: boolean;
  describedBy?: string;
  onChange: (value: number) => void;
}) {
  return (
    <div className="space-y-1">
      <Label className="sr-only" htmlFor={id}>{label}</Label>
      <Select
        value={String(value)}
        disabled={disabled}
        onValueChange={(next) => onChange(Number(next))}
      >
        <SelectTrigger
          id={id}
          aria-invalid={Boolean(describedBy)}
          aria-describedby={describedBy}
          className="w-full tabular-nums"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((minute) => (
            <SelectItem key={minute} value={String(minute)}>{formatMinute(minute)}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
