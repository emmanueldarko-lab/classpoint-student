import type { ReactNode } from "react";
import { BrowserRouter, HashRouter, Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { AuthProvider, useAuth } from "./lib/auth";
import { AppShell } from "./components/layout/AppShell";
import { Spinner } from "./components/common/Ui";
import { ForgotPasswordPage, LoginPage, RegisterPage, ResetPasswordPage } from "./pages/auth/AuthPages";
import {
  StudentCorrectionsPage, StudentCoursesPage, StudentDashboardPage, StudentHistoryPage, StudentTimetablePage,
} from "./pages/student/StudentPages";
import { FaceEnrolmentPage } from "./pages/student/FaceEnrolmentPage";
import {
  ActivatePage, CoursesPage, LivePage, RecordsPage, RepDashboardPage, ReportsPage, SettingsPage,
  StudentsPage, TakeAttendancePage, TimetablePage,
} from "./pages/representative/RepPages";
import { AdminPage } from "./pages/admin/AdminPage";
import { CorrectionReviewPage, NotFoundPage, NotificationsPage, PrivacyPage, ProfilePage } from "./pages/SharedPages";
import type { Role } from "../shared/types";

type AppMode = "student" | "admin";

const staff: Role[] = ["COURSE_REPRESENTATIVE", "UNIVERSITY_ADMIN", "SUPER_ADMIN"];
const admins: Role[] = ["UNIVERSITY_ADMIN", "SUPER_ADMIN"];
const studentRoles: Role[] = ["STUDENT"];

function WrongApp({ mode }: { mode: AppMode }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const target = mode === "student" ? "student" : "admin";
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f8fbff] px-5">
      <div className="card-pad w-full max-w-md text-center">
        <h1 className="text-xl font-bold text-slate-900">Wrong workspace</h1>
        <p className="muted mt-3">
          You are signed in as <strong>{user?.fullName}</strong> ({user?.role}). This is the {mode} app.
          Open the {target} app to continue with that account.
        </p>
        <button
          className="btn-secondary mt-6 w-full"
          onClick={async () => { await logout(); navigate("/login", { replace: true }); }}
        >
          Sign out
        </button>
      </div>
    </div>
  );
}

function Protected({ children, roles, mode }: { children: ReactNode; roles?: Role[]; mode: AppMode }) {
  const { user, loading } = useAuth();
  if (loading) return <div className="flex min-h-screen items-center justify-center"><Spinner /></div>;
  if (!user) return <Navigate to="/login" replace />;
  if (mode === "student" && user.role !== "STUDENT") return <WrongApp mode="student" />;
  if (mode === "admin" && user.role === "STUDENT") return <WrongApp mode="admin" />;
  if (roles && !roles.includes(user.role)) return <Navigate to="/dashboard" replace />;
  return <AppShell mode={mode}>{children}</AppShell>;
}

function AppRoutes({ mode }: { mode: AppMode }) {
  const p = (children: ReactNode, roles?: Role[]) => (
    <Protected mode={mode} roles={roles}>{children}</Protected>
  );

  if (mode === "student") {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage showRegister />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/privacy" element={<PrivacyPage />} />

        <Route path="/dashboard" element={p(<StudentDashboardPage />, studentRoles)} />
        <Route path="/face-enrolment" element={p(<FaceEnrolmentPage />, studentRoles)} />
        <Route path="/courses" element={p(<StudentCoursesPage />, studentRoles)} />
        <Route path="/timetable" element={p(<StudentTimetablePage />, studentRoles)} />
        <Route path="/records" element={p(<StudentHistoryPage />, studentRoles)} />
        <Route path="/corrections" element={p(<StudentCorrectionsPage />, studentRoles)} />
        <Route path="/notifications" element={p(<NotificationsPage />, studentRoles)} />
        <Route path="/profile" element={p(<ProfilePage />, studentRoles)} />

        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    );
  }

  return (
    <Routes>
      <Route path="/login" element={<LoginPage showRegister={false} />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/privacy" element={<PrivacyPage />} />

      <Route path="/dashboard" element={p(<RepDashboardPage />, staff)} />
      <Route path="/courses" element={p(<CoursesPage />, staff)} />
      <Route path="/students" element={p(<StudentsPage />, staff)} />
      <Route path="/timetable" element={p(<TimetablePage />, staff)} />
      <Route path="/take-attendance" element={p(<TakeAttendancePage />, staff)} />
      <Route path="/activate" element={p(<ActivatePage />, staff)} />
      <Route path="/live" element={p(<LivePage />, staff)} />
      <Route path="/records" element={p(<RecordsPage />, staff)} />
      <Route path="/reports" element={p(<ReportsPage />, staff)} />
      <Route path="/settings" element={p(<SettingsPage />, staff)} />
      <Route path="/admin" element={p(<AdminPage />, admins)} />
      <Route path="/corrections" element={p(<CorrectionReviewPage />, staff)} />
      <Route path="/notifications" element={p(<NotificationsPage />, staff)} />
      <Route path="/profile" element={p(<ProfilePage />, staff)} />

      <Route path="/" element={<Navigate to="/dashboard" replace />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}

function Shell({ mode }: { mode: AppMode }) {
  // The admin app uses hash routing so it can live at /admin.html without
  // depending on server-side SPA fallback on Vercel or the dev server.
  const Router = mode === "admin" ? HashRouter : BrowserRouter;
  return (
    <Router>
      <AuthProvider>
        <AppRoutes mode={mode} />
      </AuthProvider>
    </Router>
  );
}

export function StudentApp() {
  return <Shell mode="student" />;
}

export function AdminApp() {
  return <Shell mode="admin" />;
}

export default StudentApp;
