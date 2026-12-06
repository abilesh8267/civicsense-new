import { CheckCircle2, Clock, AlertCircle, ShieldAlert, XCircle, Wrench } from 'lucide-react';
import type { ComplaintStatus, PriorityLevel } from '../types/civic.ts';

export const STATUS_META: Record<
  ComplaintStatus,
  { label: string; textClass: string; dotClass: string; Icon: typeof Clock }
> = {
  submitted: {
    label: 'Submitted',
    textClass: 'text-slate-700',
    dotClass: 'text-slate-500',
    Icon: Clock,
  },
  under_review: {
    label: 'Under Review',
    textClass: 'text-violet-700',
    dotClass: 'text-violet-600',
    Icon: AlertCircle,
  },
  in_progress: {
    label: 'In Progress',
    textClass: 'text-orange-700',
    dotClass: 'text-orange-600',
    Icon: Wrench,
  },
  resolved: {
    label: 'Resolved',
    textClass: 'text-emerald-700',
    dotClass: 'text-emerald-600',
    Icon: CheckCircle2,
  },
  rejected: {
    label: 'Closed / Rejected',
    textClass: 'text-rose-700',
    dotClass: 'text-rose-600',
    Icon: XCircle,
  },
};

export const PRIORITY_META: Record<PriorityLevel, { label: string; textClass: string }> = {
  low: { label: 'Low Priority', textClass: 'text-slate-600' },
  medium: { label: 'Medium Priority', textClass: 'text-violet-700' },
  high: { label: 'High Priority', textClass: 'text-orange-700' },
  critical: { label: 'Critical Priority', textClass: 'text-rose-700' },
};

export function StatusLabel({ status }: { status: ComplaintStatus }) {
  const meta = STATUS_META[status] || STATUS_META.submitted;
  const Icon = meta.Icon;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${meta.textClass}`}>
      <Icon className={`w-3.5 h-3.5 shrink-0 ${meta.dotClass}`} />
      <span>{meta.label}</span>
    </span>
  );
}

export function PriorityLabel({ priority }: { priority: PriorityLevel }) {
  const meta = PRIORITY_META[priority] || PRIORITY_META.medium;
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap ${meta.textClass}`}>
      {(priority === 'high' || priority === 'critical') && <ShieldAlert className="w-3.5 h-3.5 shrink-0" />}
      <span>{meta.label}</span>
    </span>
  );
}
