import * as React from 'react';
import { cn } from '@/lib/utils';

interface ProgressBarProps {
  /** 0–100 */
  value: number;
  label: string;
  className?: string;
  barClassName?: string;
  /** Minimum visible width for non-zero values so tiny counts stay visible. */
  minVisible?: number;
}

export function ProgressBar({ value, label, className, barClassName, minVisible = 0 }: ProgressBarProps) {
  const clamped = Math.max(0, Math.min(100, value));
  const width = clamped > 0 ? Math.max(minVisible, clamped) : 0;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped)}
      className={cn('h-2.5 w-full overflow-hidden rounded-full bg-slate-100', className)}
    >
      <div
        className={cn('h-full rounded-full bg-brand transition-[width] duration-300', barClassName)}
        style={{ width: `${width}%` }}
      />
    </div>
  );
}
