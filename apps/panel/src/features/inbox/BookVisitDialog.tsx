import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ApiError, command } from '../../lib/api';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { Textarea } from '../../components/ui/textarea';
import { useInventory } from '../inventory/useInventory';
import { invalidateLead } from './keys';
import { appointmentDurationOptions, stageActionLabels } from './labels';
import type { Lead } from './types';

type VisitAppointment = Lead['appointments'][number];
type VisitMode = 'book' | 'edit';

type VisitInitialValues = {
  date: string;
  time: string;
  duration: string;
  property: string;
  note: string;
};

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function localDateValue(iso: string): { date: string; time: string } | null {
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return null;
  return {
    date: `${value.getFullYear()}-${pad2(value.getMonth() + 1)}-${pad2(value.getDate())}`,
    time: `${pad2(value.getHours())}:${pad2(value.getMinutes())}`,
  };
}

function initialValues(
  mode: VisitMode,
  appointment: VisitAppointment | undefined,
): VisitInitialValues {
  if (mode === 'book' || !appointment) {
    return { date: '', time: '10:00', duration: '60', property: 'default', note: '' };
  }
  const startsAt = localDateValue(appointment.starts_at);
  const endsAt = appointment.ends_at ? new Date(appointment.ends_at) : null;
  const minutes =
    appointment.ends_at && endsAt && !Number.isNaN(endsAt.getTime())
      ? Math.round((endsAt.getTime() - new Date(appointment.starts_at).getTime()) / 60_000)
      : 60;
  return {
    date: startsAt?.date ?? '',
    time: startsAt?.time ?? '10:00',
    duration: String(minutes > 0 ? minutes : 60),
    property: appointment.property_id ?? 'none',
    note: appointment.note ?? '',
  };
}

function visitErrorMessage(error: unknown, mode: VisitMode): string {
  const fallback = mode === 'edit'
    ? 'No pudimos cambiar la cita. Inténtalo de nuevo.'
    : 'No pudimos agendar la visita. Inténtalo de nuevo.';
  if (error instanceof ApiError) {
    if (error.code === 'forbidden') {
      return mode === 'edit'
        ? 'No tienes permiso para cambiar esta cita.'
        : 'No tienes permiso para agendar esta visita.';
    }
    if (error.code === 'invalid_input') {
      switch (error.reason) {
        case 'too soon':
          return 'La cita debe agendarse con al menos una hora de anticipación.';
        case 'outside availability':
          return 'El horario está fuera de tu disponibilidad.';
        case 'slot taken':
          return 'Ya tienes otra cita en ese horario.';
        case 'lead already has an appointment':
          return 'El lead ya tiene una cita próxima.';
        case 'lead is trashed':
          return 'Reabre el lead antes de agendar una visita.';
        case 'lead is discarded':
          return 'El asistente descartó este lead. Reábrelo para agendar una visita.';
        case 'lead not found':
          return 'No encontramos este lead.';
        case 'appointment not found':
          return 'No encontramos esta cita. Puede que ya se haya cancelado.';
        case 'property not found':
          return 'No encontramos la propiedad seleccionada. Vuelve a elegirla.';
        case 'end must be after start':
          return 'La cita debe terminar después de empezar.';
        default:
          return mode === 'edit'
            ? 'Revisa la fecha, la hora, la duración y la propiedad e inténtalo de nuevo.'
            : 'Revisa la fecha, la hora y la duración e inténtalo de nuevo.';
      }
    }
    if (error.code === 'not_found') {
      return mode === 'edit' ? 'No encontramos esta cita.' : 'No encontramos este lead.';
    }
  }
  return fallback;
}

const timeSlots = Array.from({ length: 29 }, (_, index) => {
  const minutes = 7 * 60 + index * 30;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
});

function activeProperties(groups: ReturnType<typeof useInventory>['groups']) {
  const items: { id: string; name: string }[] = [];
  const seen = new Set<string>();
  const walk = (nodes: ReturnType<typeof useInventory>['groups'][number]['roots']) => {
    for (const node of nodes) {
      if (node.active && !seen.has(node.id)) {
        seen.add(node.id);
        items.push({ id: node.id, name: node.name });
      }
      walk(node.children);
    }
  };
  for (const group of groups) walk(group.roots);
  return items.sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

function VisitFormDialog({
  mode,
  leadId,
  anchorPropertyId,
  appointment,
  onClose,
  onPendingChange,
}: {
  mode: VisitMode;
  leadId: string;
  anchorPropertyId?: string | null;
  appointment?: VisitAppointment;
  onClose: () => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const [initial] = useState(() => initialValues(mode, appointment));
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  const [duration, setDuration] = useState(initial.duration);
  const [property, setProperty] = useState(initial.property);
  const [note, setNote] = useState(initial.note);
  const [localError, setLocalError] = useState<string | null>(null);
  const inventory = useInventory({ active: true });

  const today = new Date();
  const minDate = `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}`;

  const book = useMutation({
    mutationFn: (input: {
      starts_at: string;
      duration_minutes: number;
      property_id?: string | null;
      note?: string;
    }) => command('appointment.book', { lead_id: leadId, ...input }),
    onMutate: () => onPendingChange(true),
    onSettled: () => onPendingChange(false),
    onSuccess: async () => {
      onClose();
      await invalidateLead(leadId);
    },
  });
  const update = useMutation({
    mutationFn: (input: {
      activity_id: string;
      starts_at?: string;
      duration_minutes?: number;
      property_id?: string | null;
      note?: string | null;
    }) => command('appointment.update', input),
    onMutate: () => onPendingChange(true),
    onSettled: () => onPendingChange(false),
    onSuccess: async () => {
      onClose();
      await invalidateLead(leadId);
    },
  });

  const pending = mode === 'edit' ? update.isPending : book.isPending;
  const isError = mode === 'edit' ? update.isError : book.isError;
  const error = mode === 'edit' ? update.error : book.error;
  const errorMessage = localError ?? (isError ? visitErrorMessage(error, mode) : null);

  const properties = activeProperties(inventory.groups);
  const propertyOptions = properties.map((item) => ({ value: item.id, label: item.name }));
  if (
    mode === 'edit' &&
    appointment?.property_id &&
    !propertyOptions.some((option) => option.value === appointment.property_id)
  ) {
    propertyOptions.push({
      value: appointment.property_id,
      label: appointment.property_name ?? 'Propiedad actual',
    });
  }
  const anchorName = anchorPropertyId
    ? properties.find((item) => item.id === anchorPropertyId)?.name
    : undefined;
  const defaultPropertyLabel = anchorName
    ? `Propiedad del lead: ${anchorName}`
    : anchorPropertyId
      ? 'Propiedad del lead'
      : 'Sin propiedad';

  const timeOptions = timeSlots.includes(time) ? timeSlots : [...timeSlots, time].sort();
  const baseDurations = appointmentDurationOptions as readonly number[];
  const durationValue = Number(duration);
  const durationOptions = baseDurations.includes(durationValue)
    ? baseDurations
    : [...baseDurations, durationValue].sort((a, b) => a - b);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError(null);
    if (!date || !time) {
      setLocalError('Elige una fecha y una hora.');
      return;
    }
    const startsAt = new Date(`${date}T${time}`);
    if (Number.isNaN(startsAt.getTime())) {
      setLocalError('Elige una fecha y hora válidas.');
      return;
    }
    const noteValue = note.trim();
    if (noteValue.length > 500) {
      setLocalError('La nota no puede tener más de 500 caracteres.');
      return;
    }

    if (mode === 'book') {
      if (startsAt.getTime() < Date.now() + 60 * 60 * 1000) {
        setLocalError('La cita debe agendarse con al menos una hora de anticipación.');
        return;
      }
      book.mutate({
        // shortcut: browser tz, upgrade to account timezone when brokers book across timezones.
        starts_at: startsAt.toISOString(),
        duration_minutes: Number(duration),
        ...(property === 'default'
          ? {}
          : { property_id: property === 'none' ? null : property }),
        ...(noteValue ? { note: noteValue } : {}),
      });
      return;
    }

    if (!appointment) return;
    const timeChanged = date !== initial.date || time !== initial.time;
    const durationChanged = duration !== initial.duration;
    const propertyChanged = property !== initial.property;
    const noteChanged = note !== initial.note;
    if (!timeChanged && !durationChanged && !propertyChanged && !noteChanged) {
      setLocalError('No hay cambios para guardar.');
      return;
    }
    if ((timeChanged || durationChanged) && startsAt.getTime() < Date.now() + 60 * 60 * 1000) {
      setLocalError('La cita debe agendarse con al menos una hora de anticipación.');
      return;
    }
    const input: {
      activity_id: string;
      starts_at?: string;
      duration_minutes?: number;
      property_id?: string | null;
      note?: string | null;
    } = { activity_id: appointment.id };
    if (timeChanged) input.starts_at = startsAt.toISOString();
    if (durationChanged) input.duration_minutes = Number(duration);
    if (propertyChanged) input.property_id = property === 'none' ? null : property;
    if (noteChanged) input.note = noteValue ? noteValue : null;
    update.mutate(input);
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{mode === 'edit' ? 'Cambiar cita' : stageActionLabels.book}</DialogTitle>
        <DialogDescription>
          {mode === 'edit'
            ? 'Elige la nueva fecha, hora, duración o propiedad de la visita. La cita debe caer dentro de tu disponibilidad.'
            : 'Elige cuándo visitar al lead. La cita debe caer dentro de tu disponibilidad.'}
        </DialogDescription>
      </DialogHeader>
      <form className="space-y-4" onSubmit={submit} noValidate>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label htmlFor="visit-date">Fecha</Label>
            <Input
              id="visit-date"
              type="date"
              value={date}
              min={minDate}
              lang="es-MX"
              onChange={(event) => setDate(event.target.value)}
              aria-invalid={errorMessage ? true : undefined}
              aria-describedby={errorMessage ? 'visit-error' : undefined}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="visit-time">Hora</Label>
            <select
              id="visit-time"
              className="h-8 w-full min-w-0 border border-input bg-card px-2.5 text-sm transition-colors duration-[120ms] ease-out aria-invalid:border-destructive"
              value={time}
              onChange={(event) => setTime(event.target.value)}
              aria-invalid={errorMessage ? true : undefined}
              aria-describedby={errorMessage ? 'visit-error' : undefined}
            >
              {timeOptions.map((slot) => (
                <option key={slot} value={slot}>{slot}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="space-y-1">
          <Label htmlFor="visit-duration">Duración</Label>
          <Select value={duration} onValueChange={setDuration}>
            <SelectTrigger id="visit-duration" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {durationOptions.map((minutes) => (
                <SelectItem key={minutes} value={String(minutes)}>{minutes} min</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="visit-property">Propiedad</Label>
          <Select value={property} onValueChange={setProperty}>
            <SelectTrigger id="visit-property" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {mode === 'book' && (
                <SelectItem value="default">{defaultPropertyLabel}</SelectItem>
              )}
              {(mode === 'edit' || anchorPropertyId) && (
                <SelectItem value="none">Sin propiedad</SelectItem>
              )}
              {propertyOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="visit-note">Nota (opcional)</Label>
          <Textarea
            id="visit-note"
            maxLength={500}
            value={note}
            placeholder="Detalles para la visita"
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
        {errorMessage && (
          <p id="visit-error" role="alert" className="text-sm text-destructive">{errorMessage}</p>
        )}
        <DialogFooter>
          <Button variant="outline" type="button" onClick={onClose} disabled={pending}>Cancelar</Button>
          <Button type="submit" disabled={pending}>
            {pending
              ? mode === 'edit' ? 'Guardando…' : 'Agendando…'
              : mode === 'edit' ? 'Guardar cambios' : stageActionLabels.book}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

function VisitDialog({
  mode,
  leadId,
  anchorPropertyId,
  appointment,
}: {
  mode: VisitMode;
  leadId: string;
  anchorPropertyId?: string | null;
  appointment?: VisitAppointment;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const triggerLabel = mode === 'edit' ? 'Cambiar cita' : stageActionLabels.book;

  function onOpenChange(next: boolean) {
    if (!next && pending) return;
    setOpen(next);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">{triggerLabel}</Button>
      </DialogTrigger>
      <DialogContent>
        {open && (
          <VisitFormDialog
            mode={mode}
            leadId={leadId}
            anchorPropertyId={anchorPropertyId}
            appointment={appointment}
            onClose={() => setOpen(false)}
            onPendingChange={setPending}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

export function BookVisitDialog({
  leadId,
  anchorPropertyId,
}: {
  leadId: string;
  anchorPropertyId?: string | null;
}) {
  return <VisitDialog mode="book" leadId={leadId} anchorPropertyId={anchorPropertyId} />;
}

export function EditVisitDialog({
  leadId,
  appointment,
}: {
  leadId: string;
  appointment: VisitAppointment;
}) {
  return <VisitDialog mode="edit" leadId={leadId} appointment={appointment} />;
}
