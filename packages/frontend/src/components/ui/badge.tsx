import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium border',
  {
    variants: {
      variant: {
        active: 'bg-emerald-50 text-emerald-700 border-emerald-200/70',
        draft: 'bg-slate-100 text-slate-600 border-slate-200/80',
        closed: 'bg-rose-50 text-rose-700 border-rose-200/70',
        info: 'bg-blue-50 text-[#1D6CF2] border-blue-200/70',
        warning: 'bg-amber-50 text-amber-700 border-amber-200/70',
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
