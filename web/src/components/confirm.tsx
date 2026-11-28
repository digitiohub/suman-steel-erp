// A confirmation sheet for what cannot be undone (posting a bill or a debit note). The first button opens it; the sheet
// says what will happen; the second button does it. A refusal from the server stays in the sheet, in plain words.
import { useState, type ReactNode } from 'react';
import { message } from '../api';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from './ui/dialog';

export function ConfirmAction({
  label,
  title,
  description,
  confirmLabel,
  onConfirm,
}: {
  label: string;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  onConfirm: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Dialog open={open} onOpenChange={(o) => (setOpen(o), o || setProblem(null))}>
      <DialogTrigger asChild>
        <button type="button" className="primary">
          {label}
        </button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        {problem ? (
          <p role="alert" className="rounded-lg bg-destructive-soft px-3 py-2 text-sm text-destructive">
            {problem}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Not yet
          </Button>
          <Button
            busy={busy}
            onClick={async () => {
              setBusy(true);
              setProblem(null);
              try {
                await onConfirm();
                setOpen(false);
              } catch (err) {
                setProblem(message(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
