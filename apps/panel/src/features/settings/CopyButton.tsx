import { useEffect, useState } from 'react';
import { Button } from '../../components/ui/button';

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (state === 'idle') return;
    const timer = window.setTimeout(() => setState('idle'), 2000);
    return () => window.clearTimeout(timer);
  }, [state]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setState('copied');
    } catch {
      setState('failed');
    }
  }

  return (
    <Button variant="outline" size="sm" onClick={() => void copy()}>
      {state === 'copied' ? 'Copiado' : state === 'failed' ? 'No se pudo copiar' : `Copiar ${label}`}
    </Button>
  );
}
