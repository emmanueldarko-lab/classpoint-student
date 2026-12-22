export function formatDate(value: string | Date | null | undefined) {
  if (!value) return "—";
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" });
}

export function formatTime(value: string | Date | null | undefined) {
  if (!value) return "—";
  // Timetable times are stored as "HH:mm", not full timestamps.
  if (typeof value === "string" && /^\d{2}:\d{2}$/.test(value)) return value;
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export function statusLabel(value: string) {
  return ({ PRESENT: "Present", ABSENT: "Absent", EXCUSED: "Excused", CANCELLED: "Cancelled" } as Record<string, string>)[value] || value;
}

export function statusBadge(value: string) {
  const map: Record<string, string> = {
    PRESENT: "badge-green",
    ABSENT: "badge-red",
    EXCUSED: "badge-amber",
    CANCELLED: "badge-blue",
    ACTIVE: "badge-green",
    PENDING: "badge-amber",
    PENDING_VERIFICATION: "badge-amber",
    PENDING_REVIEW: "badge-amber",
    SUSPENDED: "badge-red",
    DISABLED: "badge-red",
    LOCKED: "badge-red",
    APPROVED: "badge-green",
    REJECTED: "badge-red",
  };
  return map[value] || "badge-blue";
}

export function countdown(expiry: string) {
  const ms = new Date(expiry).getTime() - Date.now();
  if (ms <= 0) return "Closed";
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
