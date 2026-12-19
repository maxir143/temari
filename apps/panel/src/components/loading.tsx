import type { ReactNode } from 'react';
import { cn } from '../lib/utils';

/** Carga compartida: región role=status con texto sr-only y bloques pulse. */
export function Skeleton({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">{label}</span>
      <div aria-hidden="true" className={cn('animate-pulse', !children && 'bg-foreground/10', className)}>
        {children}
      </div>
    </div>
  );
}
