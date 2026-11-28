// shadcn/ui Tooltip (Radix): a small label on hover or keyboard focus. Replaces the browser's slow, unstyled title text.
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import type { ComponentProps } from 'react';
import { cn } from '../../lib/utils';

export const TooltipProvider = TooltipPrimitive.Provider;
export const Tooltip = TooltipPrimitive.Root;
export const TooltipTrigger = TooltipPrimitive.Trigger;

export function TooltipContent({ className, sideOffset = 6, ...props }: ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        sideOffset={sideOffset}
        className={cn('z-[500] max-w-[min(20rem,90vw)] rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground shadow-lift', className)}
        {...props}
      />
    </TooltipPrimitive.Portal>
  );
}
