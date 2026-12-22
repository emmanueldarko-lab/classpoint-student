import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { NavLink, useNavigate } from "react-router-dom";
import {
  Bell,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  FileBarChart,
  GraduationCap,
  LayoutDashboard,
  LogOut,
  MapPin,
  Menu,
  ScanFace,
  Settings,
  ShieldCheck,
  UserRound,
  Users,
  X,
} from "lucide-react";
import { useAuth } from "../../lib/auth";
import { api } from "../../lib/api";

type NavItem = { to: string; label: string; icon: ReactNode };

const icon = (Component: typeof Bell) => <Component size={18} strokeWidth={1.8} />;

const common: NavItem[] = [
  { to: "/notifications", label: "Notifications", icon: icon(Bell) },
  { to: "/profile", label: "Profile", icon: icon(UserRound) },
];

const byRole: Record<string, NavItem[]> = {
  STUDENT: [
    { to: "/dashboard", label: "Dashboard", icon: icon(LayoutDashboard) },
    { to: "/face-enrolment", label: "Face ID", icon: icon(ScanFace) },
    { to: "/courses", label: "My Courses", icon: icon(BookOpen) },
    { to: "/timetable", label: "Timetable", icon: icon(CalendarDays) },
    { to: "/records", label: "Attendance History", icon: icon(ClipboardCheck) },
    { to: "/corrections", label: "Correction Requests", icon: icon(CheckCircle2) },
    ...common,
  ],
  COURSE_REPRESENTATIVE: [
    { to: "/dashboard", label: "Dashboard", icon: icon(LayoutDashboard) },
    { to: "/courses", label: "Courses", icon: icon(BookOpen) },
    { to: "/students", label: "Students", icon: icon(Users) },
    { to: "/timetable", label: "Timetable", icon: icon(CalendarDays) },
    { to: "/activate", label: "Activate Attendance", icon: icon(MapPin) },
    { to: "/live", label: "Live Attendance", icon: icon(CheckCircle2) },
    { to: "/records", label: "Attendance Records", icon: icon(ClipboardCheck) },
    { to: "/reports", label: "Reports", icon: icon(FileBarChart) },
    { to: "/settings", label: "Classroom Settings", icon: icon(Settings) },
    ...common,
  ],
  UNIVERSITY_ADMIN: [
    { to: "/dashboard", label: "Dashboard", icon: icon(LayoutDashboard) },
    { to: "/courses", label: "Courses", icon: icon(BookOpen) },
    { to: "/students", label: "People", icon: icon(Users) },
    { to: "/timetable", label: "Timetable", icon: icon(CalendarDays) },
    { to: "/activate", label: "Activate Attendance", icon: icon(MapPin) },
    { to: "/live", label: "Live Attendance", icon: icon(CheckCircle2) },
    { to: "/records", label: "Attendance Records", icon: icon(ClipboardCheck) },
    { to: "/reports", label: "Reports", icon: icon(FileBarChart) },
    { to: "/admin", label: "Institution Admin", icon: icon(ShieldCheck) },
    ...common,
  ],
  SUPER_ADMIN: [
    { to: "/dashboard", label: "Dashboard", icon: icon(LayoutDashboard) },
    { to: "/courses", label: "Courses", icon: icon(BookOpen) },
    { to: "/students", label: "People", icon: icon(Users) },
    { to: "/timetable", label: "Timetable", icon: icon(CalendarDays) },
    { to: "/activate", label: "Activate Attendance", icon: icon(MapPin) },
    { to: "/live", label: "Live Attendance", icon: icon(CheckCircle2) },
    { to: "/records", label: "Attendance Records", icon: icon(ClipboardCheck) },
    { to: "/reports", label: "Reports", icon: icon(FileBarChart) },
    { to: "/settings", label: "Classroom Settings", icon: icon(Settings) },
    { to: "/admin", label: "Platform Admin", icon: icon(ShieldCheck) },
    ...common,
  ],
};

const roleLabels: Record<string, string> = {
  STUDENT: "Student",
  COURSE_REPRESENTATIVE: "Course Representative",
  UNIVERSITY_ADMIN: "University Admin",
  SUPER_ADMIN: "Super Admin",
};

export function AppShell({ children, mode = "student" }: { children: ReactNode; mode?: "student" | "admin" }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const roleItems = mode === "student"
    ? byRole.STUDENT
    : (byRole[user?.role || "COURSE_REPRESENTATIVE"] || byRole.COURSE_REPRESENTATIVE);
  const items = mode === "admin"
    ? [
        { to: "/take-attendance", label: "Take Attendance", icon: icon(MapPin) },
        ...roleItems.filter((item) => item.to !== "/activate"),
        { to: "/activate", label: "Scheduled Activation", icon: icon(CalendarDays) },
      ]
    : roleItems;
  const notifications = useQuery({
    queryKey: ["notifications", user?.id],
    queryFn: () => api<Array<{ id: string; readStatus: boolean }>>("/notifications"),
    enabled: Boolean(user),
    refetchInterval: 5000,
  });
  const unread = notifications.data?.filter((n) => !n.readStatus).length ?? 0;
  const liveSessions = useQuery({
    queryKey: ["active-sessions-global", user?.id],
    queryFn: () => api<Array<{ id: string; course: { courseCode: string; courseTitle: string }; expiryTime: string }>>("/attendance-sessions/active"),
    enabled: Boolean(user) && mode === "student",
    refetchInterval: 5000,
  });
  const liveSession = mode === "student" ? liveSessions.data?.[0] : undefined;

  const handleLogout = async () => {
    await logout();
    navigate("/login", { replace: true });
  };

  return (
    <div className="min-h-screen bg-[#f8fbff]">
      {open && <div className="fixed inset-0 z-30 bg-slate-900/40 lg:hidden" onClick={() => setOpen(false)} />}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 flex-col border-r border-slate-200 bg-white transition-transform lg:translate-x-0 ${open ? "translate-x-0" : "-translate-x-full"}`}
      >
        <div className="flex h-16 items-center justify-between border-b border-slate-100 px-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-600 text-white">
              <GraduationCap size={20} />
            </div>
            <div>
              <p className="text-sm font-bold tracking-wide text-brand-900">CLASSPOINT</p>
              <p className="text-[10px] uppercase tracking-widest text-slate-400">Smart attendance</p>
            </div>
          </div>
          <button className="rounded p-1 text-slate-500 lg:hidden" onClick={() => setOpen(false)} aria-label="Close navigation">
            <X size={20} />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4">
          <p className="mb-2 px-3 text-[10px] font-semibold uppercase tracking-widest text-slate-400">Workspace</p>
          <div className="space-y-1">
            {items.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={() => setOpen(false)}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition ${isActive ? "bg-brand-50 text-brand-700" : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"}`
                }
              >
                {item.icon}
                {item.label}
              </NavLink>
            ))}
          </div>
        </nav>

        <div className="border-t border-slate-100 p-4">
          <div className="flex items-center gap-3 rounded-lg bg-slate-50 p-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-brand-100 text-sm font-bold text-brand-700">
              {user?.fullName?.slice(0, 1).toUpperCase() || "?"}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-slate-800">{user?.fullName}</p>
              <p className="text-xs text-slate-500">{roleLabels[user?.role || "STUDENT"]}</p>
            </div>
          </div>
          <button onClick={handleLogout} className="mt-3 flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-slate-600 hover:bg-rose-50 hover:text-rose-700">
            <LogOut size={17} /> Logout
          </button>
        </div>
      </aside>

      <div className="lg:pl-72">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-slate-200 bg-white/95 px-4 backdrop-blur sm:px-8">
          <button className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden" onClick={() => setOpen(true)} aria-label="Open navigation">
            <Menu size={22} />
          </button>
          <div className="hidden text-sm text-slate-500 sm:block">
            Accurate Attendance. Verified Presence. Smarter Classrooms.
            <span className="ml-3 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
              {mode === "student" ? "Student app" : "Admin app"}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <NavLink to="/notifications" className="relative rounded-lg p-2 text-slate-500 hover:bg-slate-100" aria-label="Notifications">
              <Bell size={19} />
              {unread > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
                  {unread > 9 ? "9+" : unread}
                </span>
              )}
            </NavLink>
            <span className="rounded-full bg-brand-50 px-3 py-1 text-xs font-semibold text-brand-700">
              {roleLabels[user?.role || "STUDENT"]}
            </span>
          </div>
        </header>
        {mode === "student" && user && !user.faceEnrolled && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-2.5 sm:px-8">
            <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
              <span><strong>Face ID not set up.</strong> Enrol your face once so you can verify your identity when marking attendance.</span>
              <NavLink to="/face-enrolment" className="btn-primary btn-sm"><ScanFace size={14} /> Set up Face ID</NavLink>
            </div>
          </div>
        )}
        {liveSession && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-3 sm:px-8">
            <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-bold text-amber-900">ATTENDANCE IS NOW ACTIVE</p>
                <p className="text-xs text-amber-800">{liveSession.course.courseCode} — {liveSession.course.courseTitle}. Mark yourself present before it closes.</p>
              </div>
              <NavLink to="/dashboard" className="btn-primary btn-sm"><MapPin size={15} /> Mark attendance</NavLink>
            </div>
          </div>
        )}
        <main className="mx-auto max-w-[1400px] px-4 py-6 sm:px-8 sm:py-8">{children}</main>
      </div>
    </div>
  );
}
