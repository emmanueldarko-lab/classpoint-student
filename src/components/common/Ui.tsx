import type { ReactNode } from "react";

export function StatCard({ label, value, hint, icon }: { label: string; value: ReactNode; hint?: string; icon?: ReactNode }) {
  return (
    <div className="card-pad">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
          <p className="mt-2 text-2xl font-bold text-slate-900">{value}</p>
          {hint && <p className="muted mt-1">{hint}</p>}
        </div>
        {icon && <div className="rounded-lg bg-brand-50 p-2 text-brand-600">{icon}</div>}
      </div>
    </div>
  );
}

export function Badge({ value, children }: { value: string; children?: ReactNode }) {
  const map: Record<string, string> = {
    PRESENT: "badge-green",
    ACTIVE: "badge-green",
    APPROVED: "badge-green",
    VERIFIED: "badge-green",
    SUCCESS: "badge-green",
    ABSENT: "badge-red",
    REJECTED: "badge-red",
    FAILED: "badge-red",
    SUSPENDED: "badge-red",
    DISABLED: "badge-red",
    LOCKED: "badge-red",
    ERROR: "badge-red",
    EXCUSED: "badge-amber",
    PENDING: "badge-amber",
    PENDING_VERIFICATION: "badge-amber",
    PENDING_REVIEW: "badge-amber",
    REVIEW: "badge-amber",
    NOT_ENROLLED: "badge-amber",
    WARNING: "badge-amber",
    CANCELLED: "badge-blue",
    INFO: "badge-blue",
    SUPERSEDED: "badge-blue",
    REVOKED: "badge-red",
  };
  return <span className={map[value] || "badge-blue"}>{children || value}</span>;
}

export function Spinner() {
  return (
    <div className="flex items-center justify-center py-12">
      <div className="h-7 w-7 animate-spin rounded-full border-2 border-brand-200 border-t-brand-600" />
    </div>
  );
}

export function ErrorBox({ message }: { message: string }) {
  return (
    <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700" role="alert">
      {message}
    </div>
  );
}

export function EmptyState({ title, message }: { title: string; message?: string }) {
  return (
    <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-6 py-10 text-center">
      <p className="font-semibold text-slate-700">{title}</p>
      {message && <p className="muted mt-1">{message}</p>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="muted mt-1">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}
