import * as React from 'react';
import { cn } from '@/lib/utils';
import { Label } from '@/components/ui/input';

export interface FieldControlProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
  'aria-required'?: true;
}

interface FieldProps {
  label: React.ReactNode;
  required?: boolean;
  optional?: boolean;
  hint?: React.ReactNode;
  error?: string | null;
  className?: string;
  /** Right-aligned helper next to the label, e.g. a character counter. */
  aside?: React.ReactNode;
  children: (control: FieldControlProps) => React.ReactNode;
}

/**
 * Label + control + hint/error wiring. Passing the returned props to the control makes the
 * label, description and error programmatically associated (WCAG 1.3.1 / 3.3.1 / 3.3.3).
 */
export function Field({ label, required, optional, hint, error, className, aside, children }: FieldProps) {
  const uid = React.useId();
  const id = `f${uid.replace(/:/g, '')}`;
  const hintId = hint && !error ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined;

  return (
    <div className={cn('space-y-1.5', className)}>
      <div className="flex items-baseline justify-between gap-2">
        <Label htmlFor={id}>
          {label}
          {required && (
            <>
              <span aria-hidden="true" className="ml-0.5 text-rose-600">
                *
              </span>
              <span className="sr-only"> (required)</span>
            </>
          )}
          {optional && <span className="ml-1 font-normal text-slate-500">(optional)</span>}
        </Label>
        {aside && <span className="text-xs text-slate-500">{aside}</span>}
      </div>
      {children({
        id,
        'aria-describedby': describedBy,
        'aria-invalid': error ? true : undefined,
        'aria-required': required ? true : undefined,
      })}
      {error ? (
        <p id={errorId} className="text-xs font-medium text-rose-700">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="text-xs text-slate-600">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
