// shadcn/ui Button, on the ERP's theme colours. The variants match the ERP's existing buttons: navy main button,
// light secondary, outlined, red-outlined danger, and a quiet text button.
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { Loader2 } from 'lucide-react';
import type { ButtonHTMLAttributes } from 'react';
import { cn } from '../../lib/utils';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-[length:inherit] font-semibold transition-[background,box-shadow,transform] duration-150 ease-out active:scale-[0.97] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-ring/25 disabled:pointer-events-none disabled:opacity-55 motion-reduce:transition-none motion-reduce:active:scale-100',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground shadow-card hover:bg-primary-hover',
        secondary: 'bg-secondary text-secondary-foreground hover:brightness-95',
        outline: 'border border-border bg-card text-foreground hover:bg-accent',
        destructive: 'border border-destructive bg-card text-destructive hover:bg-destructive-soft',
        ghost: 'text-foreground hover:bg-accent',
        link: 'text-primary-hover underline underline-offset-4',
      },
      size: { default: 'min-h-10 px-4 py-2', sm: 'min-h-9 px-3 py-1.5', icon: 'size-10' },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  /** Shows a spinner and disables the button while an action runs. */
  busy?: boolean;
}

export function Button({ className, variant, size, asChild, busy, children, disabled, type = 'button', ...props }: ButtonProps) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp className={cn(buttonVariants({ variant, size }), className)} disabled={disabled || busy} type={asChild ? undefined : type} {...props}>
      {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
      {children}
    </Comp>
  );
}
