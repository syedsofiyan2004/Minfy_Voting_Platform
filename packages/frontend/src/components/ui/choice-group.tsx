import * as React from 'react';
import { cn } from '@/lib/utils';

export interface ChoiceOption<T extends string> {
  value: T;
  label: string;
  description?: React.ReactNode;
  disabled?: boolean;
}

interface ChoiceGroupProps<T extends string> {
  legend: React.ReactNode;
  name: string;
  value: T;
  onChange: (value: T) => void;
  options: ChoiceOption<T>[];
  /** `segmented` = compact joined buttons; `cards` = stacked option cards with descriptions. */
  variant?: 'segmented' | 'cards';
  disabled?: boolean;
  required?: boolean;
  hint?: React.ReactNode;
  className?: string;
}

/**
 * Radio-based choice control. Native radios give correct semantics, roving arrow-key
 * navigation and form behaviour for free; only the visuals are custom.
 */
export function ChoiceGroup<T extends string>({
  legend,
  name,
  value,
  onChange,
  options,
  variant = 'segmented',
  disabled,
  required,
  hint,
  className,
}: ChoiceGroupProps<T>) {
  const hintId = React.useId();
  return (
    <fieldset className={cn('min-w-0 space-y-2', className)} disabled={disabled} aria-describedby={hint ? hintId : undefined}>
      <legend className="text-sm font-medium text-slate-700">
        {legend}
        {required && (
          <>
            <span aria-hidden="true" className="ml-0.5 text-rose-600">
              *
            </span>
            <span className="sr-only"> (required)</span>
          </>
        )}
      </legend>
      {hint && (
        <p id={hintId} className="text-xs text-slate-600">
          {hint}
        </p>
      )}
      <div
        className={cn(
          variant === 'segmented'
            ? 'grid overflow-hidden rounded-lg border border-slate-300 bg-white'
            : 'grid gap-2',
          variant === 'segmented' && options.length === 3 && 'grid-cols-3',
          variant === 'segmented' && options.length === 2 && 'grid-cols-2'
        )}
      >
        {options.map((option, idx) => {
          const checked = option.value === value;
          return (
            <label
              key={option.value}
              className={cn(
                'relative flex min-h-11 items-start gap-3 text-sm transition-colors has-[:focus-visible]:z-10 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand/60 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50',
                variant === 'segmented'
                  ? cn(
                      'items-center justify-center px-2 py-2 text-center font-medium',
                      idx > 0 && 'border-l border-slate-300',
                      checked ? 'bg-brand text-white' : 'bg-white text-slate-700 hover:bg-slate-50'
                    )
                  : cn(
                      'rounded-lg border px-3.5 py-3',
                      checked
                        ? 'border-brand bg-brand-soft/60'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/70'
                    )
              )}
            >
              <input
                type="radio"
                name={name}
                value={option.value}
                checked={checked}
                disabled={option.disabled}
                onChange={() => onChange(option.value)}
                className={variant === 'segmented' ? 'sr-only' : 'mt-0.5 h-4 w-4 shrink-0 accent-brand'}
              />
              {variant === 'segmented' ? (
                <span>{option.label}</span>
              ) : (
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-slate-900">{option.label}</span>
                  {option.description && (
                    <span className="mt-0.5 block text-xs font-normal leading-snug text-slate-600">
                      {option.description}
                    </span>
                  )}
                </span>
              )}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
