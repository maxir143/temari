import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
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
import { ApiError, command } from '../../lib/api';

export function NewLeadDialog() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationFn: (input: { name?: string; contacts: { kind: 'phone' | 'email'; value: string }[]; source: 'manual' }) =>
      command('lead.ingest', input),
    gcTime: 0,
  });

  function reset() {
    setName('');
    setPhone('');
    setEmail('');
    setError(null);
    mutation.reset();
  }

  function onOpenChange(next: boolean) {
    // A pending ingest still owns this dialog: a reopened draft must not inherit its result.
    if (mutation.isPending) return;
    if (!next) reset();
    setOpen(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const phoneValue = phone.trim();
    const emailValue = email.trim();
    if (!phoneValue && !emailValue) {
      setError('Escribe un teléfono o un correo.');
      return;
    }

    const contacts: { kind: 'phone' | 'email'; value: string }[] = [];
    if (phoneValue) contacts.push({ kind: 'phone', value: phoneValue });
    if (emailValue) contacts.push({ kind: 'email', value: emailValue });
    const nameValue = name.trim();
    setError(null);

    try {
      const { lead_id } = await mutation.mutateAsync({
        ...(nameValue ? { name: nameValue } : {}),
        contacts,
        source: 'manual',
      });
      await queryClient.invalidateQueries({ queryKey: ['lead.list'] });
      reset();
      setOpen(false);
      navigate(`/conversaciones/${lead_id}`);
    } catch (cause) {
      setError(cause instanceof ApiError && cause.code === 'invalid_input'
        ? 'Revisa los datos del lead e inténtalo de nuevo.'
        : 'No pudimos crear el lead. Inténtalo de nuevo.');
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus aria-hidden />
          Nuevo lead
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Nuevo lead</DialogTitle>
          <DialogDescription>
            Agrega un lead a mano. Necesitas un teléfono o un correo.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => void submit(event)} noValidate>
          <div className="space-y-1">
            <Label htmlFor="new-lead-name">Nombre (opcional)</Label>
            <Input
              id="new-lead-name"
              value={name}
              placeholder="Nombre del lead"
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="new-lead-phone">Teléfono</Label>
            <Input
              id="new-lead-phone"
              type="tel"
              value={phone}
              placeholder="55 1234 5678"
              onChange={(event) => setPhone(event.target.value)}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'new-lead-error' : undefined}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="new-lead-email">Correo electrónico</Label>
            <Input
              id="new-lead-email"
              type="email"
              value={email}
              placeholder="nombre@ejemplo.com"
              onChange={(event) => setEmail(event.target.value)}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'new-lead-error' : undefined}
            />
          </div>
          {error && <p id="new-lead-error" role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? 'Creando…' : 'Crear lead'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
