// Sonner toasts, on the ERP's theme: a short "Saved" or "Posted as PV/…" that leaves by itself.
import { Toaster as Sonner, toast } from 'sonner';

export { toast };

export function Toaster() {
  return (
    <Sonner
      position="bottom-right"
      closeButton
      toastOptions={{
        classNames: {
          toast: '!rounded-xl !border-0 !bg-popover !text-popover-foreground !shadow-lift !font-sans',
          success: '!text-success',
          error: '!text-destructive',
          closeButton: '!bg-card !border-hairline',
        },
      }}
    />
  );
}
