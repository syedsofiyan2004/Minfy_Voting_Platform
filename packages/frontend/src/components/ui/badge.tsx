import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium',
  {
    variants: {
      variant: {
        active: 'bg-emerald-50 text-emerald-800 border-emerald-200/80',
        draft: 'bg-slate-100 text-slate-700 border-slate-200',
        closed: 'bg-rose-50 text-rose-800 border-rose-200/80',
        info: 'bg-brand-soft text-brand-strong border-blue-200/80',
        warning: 'bg-amber-50 text-amber-800 border-amber-200/80',
      },
    },
    defaultVariants: {
      variant: 'draft',
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export function StatusBadge({ status }: { status: 'draft' | 'active' | 'closed' }) {
  const label = status === 'active' ? 'Active' : status === 'closed' ? 'Closed' : 'Draft';
  return <Badge variant={status}>{label}</Badge>;
}
