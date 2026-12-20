import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, command, getStoredAccount, query, setStoredAccount } from '../lib/api';
import { queryClient } from '../lib/query';
import { defaultTimezone, timezones, type CountryCode } from '../lib/timezones';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select';

type Step = 'email' | 'create';

const titles: Record<Step, string> = {
  email: 'Entra al panel',
  create: 'Crea la cuenta',
};

const descriptions: Record<Step, string> = {
  email: 'Escribe el correo de la cuenta.',
  create: 'No encontramos una cuenta con ese correo. Créala para continuar.',
};

export function CuentaPage() {
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState(() => getStoredAccount() ?? '');
  const [name, setName] = useState('');
  const [country, setCountry] = useState<CountryCode>('MX');
  const [timezone, setTimezone] = useState(defaultTimezone.MX);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function validEmail(): string | null {
    const trimmed = email.trim();
    if (!trimmed) {
      setError('Escribe tu correo.');
      return null;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setError('Revisa el formato del correo.');
      return null;
    }
    return trimmed;
  }

  async function submitEmail(event: FormEvent) {
    event.preventDefault();
    const trimmed = validEmail();
    if (!trimmed) return;
    setStoredAccount(trimmed);
    setBusy(true);
    setError(null);
    try {
      await query('account.me', {});
      queryClient.clear();
      navigate('/conversaciones', { replace: true });
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'account_not_found') {
        setStep('create');
        return;
      }
      setError('No pudimos continuar. Intenta de nuevo.');
    } finally {
      setBusy(false);
    }
  }

  async function submitCreate(event: FormEvent) {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) {
      setStep('email');
      setError('Escribe tu correo.');
      return;
    }
    if (!name.trim()) {
      setError('Escribe el nombre de la inmobiliaria.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await command('account.create', {
        email: trimmed,
        name: name.trim(),
        country,
        timezone,
      });
      queryClient.clear();
      navigate('/conversaciones', { replace: true });
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'conflict' && cause.reason === 'account_exists') {
        setStep('email');
        setError('Ya existe una cuenta con ese correo. Intenta entrar de nuevo.');
        return;
      }
      setError('No pudimos crear la cuenta. Intenta de nuevo.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 text-center">
          <h1 className="inline-flex items-center justify-center gap-2 font-display text-4xl font-extrabold tracking-[-0.02em]">
            <img src="/brand/avatar-ready.svg" alt="" aria-hidden="true" className="size-10" />
            Temari
          </h1>
          <p className="text-sm text-muted-foreground">Tu bandeja de leads</p>
          <p role="note" className="mt-3 border border-hairline px-3 py-2 text-sm text-foreground">
            Herramienta interna: no expongas este panel a internet.
          </p>
        </div>
        <Card className="gap-4 border border-foreground bg-card py-5 outline outline-1 outline-hairline -outline-offset-[5px]">
          <CardHeader className="px-5">
            <CardTitle className="text-lg">{titles[step]}</CardTitle>
            <CardDescription>{descriptions[step]}</CardDescription>
          </CardHeader>
          <CardContent className="px-5">
            {step === 'email' && (
              <form className="space-y-4" onSubmit={submitEmail} noValidate>
                <div className="space-y-2">
                  <Label htmlFor="email">Correo electrónico</Label>
                  <Input
                    id="email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="tu@correo.com"
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? 'cuenta-error' : undefined}
                  />
                </div>
                <Button type="submit" className="w-full" disabled={busy}>
                  {busy ? 'Entrando…' : 'Entrar'}
                </Button>
              </form>
            )}

            {step === 'create' && (
              <form className="space-y-4" onSubmit={submitCreate} noValidate>
                <p className="text-sm text-muted-foreground">
                  Correo: <span className="font-mono text-xs text-foreground">{email.trim()}</span>{' '}
                  <Button
                    type="button"
                    variant="link"
                    className="h-auto px-1 py-0 text-xs"
                    disabled={busy}
                    onClick={() => {
                      setStep('email');
                      setError(null);
                    }}
                  >
                    Usar otro correo
                  </Button>
                </p>
                <div className="space-y-2">
                  <Label htmlFor="account-name">Nombre de la inmobiliaria</Label>
                  <Input
                    id="account-name"
                    required
                    maxLength={120}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? 'cuenta-error' : undefined}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="pais">País</Label>
                  <Select
                    value={country}
                    onValueChange={(value) => {
                      const next = value as CountryCode;
                      setCountry(next);
                      setTimezone(defaultTimezone[next]);
                    }}
                  >
                    <SelectTrigger id="pais" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="MX">México</SelectItem>
                      <SelectItem value="ES">España</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="zona-horaria">Zona horaria</Label>
                  <Select value={timezone} onValueChange={setTimezone}>
                    <SelectTrigger id="zona-horaria" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {timezones[country].map((zone) => (
                        <SelectItem key={zone.value} value={zone.value}>
                          {zone.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <Button type="submit" className="w-full" disabled={busy || !name.trim()}>
                  {busy ? 'Creando…' : 'Crear cuenta'}
                </Button>
              </form>
            )}

            {error && (
              <div className="mt-4 space-y-1">
                <p role="alert" id="cuenta-error" className="text-sm font-semibold text-destructive">{error}</p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
