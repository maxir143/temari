import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ApiError, command, query } from '../../lib/api';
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
import { invalidateLead } from './keys';
import { appointmentDurationOptions, stageActionLabels } from './labels';

function bookErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'forbidden') return 'No tienes permiso para agendar esta visita.';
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
        case 'user not a member':
          return 'Tu usuario no puede agendar en esta cuenta.';
        case 'lead not found':
          return 'No encontramos este lead.';
        default:
          return 'Revisa la fecha, la hora y la duración e inténtalo de nuevo.';
      }
    }
  }
  return 'No pudimos agendar la visita. Inténtalo de nuevo.';
}

const timeSlots = Array.from({ length: 29 }, (_, index) => {
  const minutes = 7 * 60 + index * 30;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
});

export function BookVisitDialog({ leadId }: { leadId: string }) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState('');
  const [time, setTime] = useState('10:00');
  const [duration, setDuration] = useState('60');
  const [note, setNote] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const today = new Date();
  const minDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  // Same key ProtectedRoute seeds, so the account query is already cached.
  const account = useQuery({
    queryKey: ['account', 'me'],
    queryFn: () => query('account.me', {}),
  });
  const book = useMutation({
    mutationFn: (input: {
      lead_id: string;
      user_id: string;
      starts_at: string;
      duration_minutes: number;
      note?: string;
    }) => command('appointment.book', input),
    onSuccess: async () => {
      setOpen(false);
      resetFields();
      await invalidateLead(leadId);
    },
  });

  function resetFields() {
    setDate('');
    setTime('10:00');
    setDuration('60');
    setNote('');
    setLocalError(null);
  }

  function onOpenChange(next: boolean) {
    if (book.isPending) return;
    if (!next) resetFields();
    else {
      setLocalError(null);
      book.reset();
    }
    setOpen(next);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError(null);
    const userId = account.data?.user?.id;
    if (!userId) {
      setLocalError('No pudimos identificar tu usuario. Vuelve a iniciar sesión.');
      return;
    }
    if (!date || !time) {
      setLocalError('Elige una fecha y una hora.');
      return;
    }
    const startsAt = new Date(`${date}T${time}`);
    if (Number.isNaN(startsAt.getTime())) {
      setLocalError('Elige una fecha y hora válidas.');
      return;
    }
    if (startsAt.getTime() < Date.now() + 60 * 60 * 1000) {
      setLocalError('La cita debe agendarse con al menos una hora de anticipación.');
      return;
    }
    const noteValue = note.trim();
    if (noteValue.length > 500) {
      setLocalError('La nota no puede tener más de 500 caracteres.');
      return;
    }
    book.mutate({
      lead_id: leadId,
      user_id: userId,
      // shortcut: browser tz, upgrade to account timezone when brokers book across timezones.
      starts_at: startsAt.toISOString(),
      duration_minutes: Number(duration),
      ...(noteValue ? { note: noteValue } : {}),
    });
  }

  const errorMessage = localError ?? (book.isError ? bookErrorMessage(book.error) : null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">{stageActionLabels.book}</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{stageActionLabels.book}</DialogTitle>
          <DialogDescription>
            Elige cuándo visitar al lead. La cita debe caer dentro de tu disponibilidad.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={submit} noValidate>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="book-date">Fecha</Label>
              <Input
                id="book-date"
                type="date"
                value={date}
                min={minDate}
                lang="es-MX"
                onChange={(event) => setDate(event.target.value)}
                aria-invalid={errorMessage ? true : undefined}
                aria-describedby={errorMessage ? 'book-error' : undefined}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="book-time">Hora</Label>
              <select
                id="book-time"
                className="h-8 w-full min-w-0 border border-input bg-card px-2.5 text-sm transition-colors duration-[120ms] ease-out aria-invalid:border-destructive"
                value={time}
                onChange={(event) => setTime(event.target.value)}
                aria-invalid={errorMessage ? true : undefined}
                aria-describedby={errorMessage ? 'book-error' : undefined}
              >
                {timeSlots.map((slot) => (
                  <option key={slot} value={slot}>{slot}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="book-duration">Duración</Label>
            <Select value={duration} onValueChange={setDuration}>
              <SelectTrigger id="book-duration" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {appointmentDurationOptions.map((minutes) => (
                  <SelectItem key={minutes} value={String(minutes)}>{minutes} min</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="book-note">Nota (opcional)</Label>
            <Textarea
              id="book-note"
              maxLength={500}
              value={note}
              placeholder="Detalles para la visita"
              onChange={(event) => setNote(event.target.value)}
            />
          </div>
          {errorMessage && (
            <p id="book-error" role="alert" className="text-sm text-destructive">{errorMessage}</p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
            <Button type="submit" disabled={book.isPending || account.isPending}>
              {book.isPending ? 'Agendando…' : stageActionLabels.book}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
