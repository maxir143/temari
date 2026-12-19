import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, command } from '../lib/api';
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

type Step = 'email' | 'code' | 'account';
type NewAccount = { name: string; country: CountryCode; timezone: string };
type VerifyExtra = { account?: NewAccount };

const errorMessages: Record<string, string> = {
  invalid_code: 'Código incorrecto o vencido.',
  rate_limited: 'Demasiados intentos. Espera un minuto.',
};

const titles: Record<Step, string> = {
  email: 'Inicia sesión',
  code: 'Revisa tu correo',
  account: 'Crea tu cuenta',
};

const descriptions: Record<Step, string> = {
  email: 'Te enviaremos un código a tu correo.',
  code: '',
  account: 'Cuéntanos el nombre de tu inmobiliaria para empezar.',
};

export function LoginPage() {
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [country, setCountry] = useState<CountryCode>('MX');
  const [timezone, setTimezone] = useState(defaultTimezone.MX);
  const [error, setError] = useState<string | null>(null);
  // El último pedido de código falló: la tarjeta no puede decir que lo enviamos.
  const [requestFailed, setRequestFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  async function sendCode() {
    setBusy(true);
    setError(null);
    setRequestFailed(false);
    try {
      await command('auth.otp_request', { email });
      setStep('code');
    } catch (cause) {
      setRequestFailed(true);
      setError(cause instanceof ApiError ? (errorMessages[cause.code] ?? 'No pudimos enviar el código. Intenta de nuevo.') : 'No pudimos enviar el código. Intenta de nuevo.');
    } finally {
      setBusy(false);
    }
  }

  async function verify(extra: VerifyExtra = {}) {
    setBusy(true);
    setError(null);
    try {
      await command('auth.otp_verify', { email, code, session: true, ...extra });
      await queryClient.clear();
      navigate('/conversaciones', { replace: true });
    } catch (cause) {
      if (!(cause instanceof ApiError)) {
        setError('No pudimos continuar. Intenta de nuevo.');
        return;
      }
      if (cause.code === 'account_required') {
        setStep('account');
        return;
      }
      if (cause.code === 'account_choice_required') {
        setError('Tienes varias cuentas; contacta a soporte.');
        return;
      }
      setError(errorMessages[cause.code] ?? 'No pudimos continuar. Intenta de nuevo.');
    } finally {
      setBusy(false);
    }
  }

  function submitEmail(event: FormEvent) {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) {
      setError('Escribe tu correo.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setError('Revisa el formato del correo.');
      return;
    }
    void sendCode();
  }

  function submitCode(event: FormEvent) {
    event.preventDefault();
    if (!code.trim()) {
      setError('Escribe el código.');
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      setError('El código debe tener 6 dígitos.');
      return;
    }
    void verify();
  }

  function submitAccount(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) {
      setError('Escribe el nombre de la inmobiliaria.');
      return;
    }
    void verify({ account: { name, country, timezone } });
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
        </div>
        <Card className="gap-4 border border-foreground bg-card py-5 outline outline-1 outline-hairline -outline-offset-[5px]">
          <CardHeader className="px-5">
            <CardTitle className="text-lg">{titles[step]}</CardTitle>
            <CardDescription>
              {step === 'code'
                ? requestFailed
                  ? `No pudimos enviar el código a ${email}`
                  : `Te enviamos un código a ${email}`
                : descriptions[step]}
            </CardDescription>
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
                    aria-describedby={error ? 'login-error' : undefined}
                  />
                </div>
                <Button type="submit" className="w-full" disabled={busy}>
                  {busy ? 'Enviando…' : 'Enviar código'}
                </Button>
              </form>
            )}

            {step === 'code' && (
              <form className="space-y-4" onSubmit={submitCode} noValidate>
                <div className="space-y-2">
                  <Label htmlFor="code">Código de 6 dígitos</Label>
                  <Input
                    id="code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    required
                    value={code}
                    onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
                    placeholder="••••••"
                    className="font-mono tracking-[0.3em] placeholder:text-muted-foreground/60"
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? 'login-error' : undefined}
                  />
                  {code.length !== 6 && (
                    <p className="text-xs text-muted-foreground">Escribe los 6 dígitos del código.</p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    ¿No llegó? Revisa spam. Máximo 3 códigos cada 10 min.
                  </p>
                </div>
                <Button type="submit" className="w-full" disabled={busy || code.length !== 6}>
                  {busy ? 'Verificando…' : 'Entrar'}
                </Button>
                <div className="flex items-center gap-2">
                  <Button type="button" variant="link" className="flex-1" disabled={busy} onClick={() => void sendCode()}>
                    Reenviar código
                  </Button>
                  <Button
                    type="button"
                    variant="link"
                    className="flex-1"
                    disabled={busy}
                    onClick={() => {
                      setStep('email');
                      setCode('');
                      setError(null);
                      setRequestFailed(false);
                    }}
                  >
                    Usar otro correo
                  </Button>
                </div>
              </form>
            )}

            {step === 'account' && (
              <form className="space-y-4" onSubmit={submitAccount} noValidate>
                <div className="space-y-2">
                  <Label htmlFor="account-name">Nombre de la inmobiliaria</Label>
                  <Input
                    id="account-name"
                    required
                    maxLength={120}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? 'login-error' : undefined}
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
                <Button type="button" variant="ghost" className="w-full" onClick={() => setStep('code')}>
                  Volver
                </Button>
              </form>
            )}

            {error && (
              <div className="mt-4 space-y-1">
                <p role="alert" id="login-error" className="text-sm font-semibold text-destructive">{error}</p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
