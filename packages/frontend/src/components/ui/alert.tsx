import * as React from 'react';
import { AlertCircle, CheckCircle2, Info, TriangleAlert } from 'lucide-react';
import { cn } from '@/lib/utils';

type AlertVariant = 'error' | 'success' | 'warning' | 'info';

const styles: Record<AlertVariant, { box: string; icon: string; Icon: typeof Info }> = {
  error: { box: 'border-rose-200 bg-rose-50 text-rose-900', icon: 'text-rose-600', Icon: AlertCircle },
  success: {
    box: 'border-emerald-200 bg-emerald-50 text-emerald-900',
    icon: 'text-emerald-600',
    Icon: CheckCircle2,
  },
  warning: { box: 'border-amber-200 bg-amber-50 text-amber-900', icon: 'text-amber-600', Icon: TriangleAlert },
  info: { box: 'border-blue-200 bg-brand-soft text-slate-900', icon: 'text-brand', Icon: Info },
};

interface AlertProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  variant?: AlertVariant;
  title?: React.ReactNode;
  /** Optional trailing action such as a Retry button. */
  action?: React.ReactNode;
}

/** Consistent inline message. Errors are announced assertively, everything else politely. */
export const Alert = React.forwardRef<HTMLDivElement, AlertProps>(
  ({ variant = 'info', title, action, className, children, ...props }, ref) => {
    const { box, icon, Icon } = styles[variant];
    return (
      <div
        ref={ref}
        role={variant === 'error' ? 'alert' : 'status'}
        tabIndex={variant === 'error' ? -1 : undefined}
        className={cn('flex items-start gap-3 rounded-lg border px-3.5 py-3 text-sm', box, className)}
        {...props}
      >
        <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', icon)} aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-0.5">
          {title && <p className="font-medium">{title}</p>}
          {children && <div className="text-[13px] leading-relaxed opacity-90">{children}</div>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
    );
  }
);
Alert.displayName = 'Alert';
