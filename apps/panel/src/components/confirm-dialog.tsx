import { useEffect, useState } from 'react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  confirmText,
  destructive = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  confirmText?: string;
  destructive?: boolean;
  onConfirm: () => void;
}) {
  const [typedText, setTypedText] = useState('');

  useEffect(() => {
    setTypedText('');
  }, [open]);

  const confirmed = () => {
    onConfirm();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {confirmText !== undefined && (
          <div className="grid gap-2">
            <Label htmlFor="confirm-dialog-text">{`Escribe ${confirmText} para confirmar`}</Label>
            <Input
              id="confirm-dialog-text"
              className="font-mono"
              autoComplete="off"
              spellCheck={false}
              value={typedText}
              onChange={(event) => setTypedText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && typedText === confirmText) {
                  event.preventDefault();
                  confirmed();
                }
              }}
            />
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button
            variant={destructive ? 'destructive' : 'default'}
            disabled={confirmText !== undefined && typedText !== confirmText}
            onClick={confirmed}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
