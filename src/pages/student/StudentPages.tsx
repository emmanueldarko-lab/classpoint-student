import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { BookOpen, CalendarDays, CheckCircle2, ClipboardCheck, MapPin, Percent, ScanFace, X } from "lucide-react";
import { api, ApiClientError } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { formatDate, formatTime, statusBadge } from "../../lib/format";
import { Badge, EmptyState, ErrorBox, PageHeader, Spinner, StatCard } from "../../components/common/Ui";
import { FaceCapture, type FaceVerificationResponse } from "../../components/biometric/FaceCapture";

type Course = { id: string; courseCode: string; courseTitle: string; creditHours: number; department?: { name: string } };
type ActiveSession = {
  id: string; courseId: string; course: { courseCode: string; courseTitle: string };
  classroom: { name: string }; startTime: string; expiryTime: string; status: string;
};
type Lecture = {
  scheduleId: string; courseId: string; startTime: string; endTime: string; date: string;
  cancelled: boolean; course: { courseCode: string; courseTitle: string } | null;
  classroom: { name: string; building: string | null } | null;
};
type Summary = { totalScheduled: number; totalCounted: number; present: number; absent: number; excused: number; cancelled: number; percentage: number };
type Record = {
  id: string; attendanceDate: string; status: string; markedAt: string | null;
  course: { courseCode: string; courseTitle: string }; session: { startTime: string };
};

const GEO_OPTIONS: PositionOptions = { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 };

function geoMessage(error: GeolocationPositionError) {
  if (error.code === error.PERMISSION_DENIED) {
    return "Location permission is required to verify your classroom presence. Enable location access and try again.";
  }
  return "Your location could not be verified accurately. Please enable your device's location service and try again.";
}

export function StudentDashboardPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [result, setResult] = useState<{ message: string; course: string; date: string; time: string; status: string } | null>(null);
  const [locationError, setLocationError] = useState("");
  const [autoMessage, setAutoMessage] = useState("");
  const [alertSession, setAlertSession] = useState<ActiveSession | null>(null);
  const [faceSession, setFaceSession] = useState<{ id: string; label: string; auto: boolean } | null>(null);
  const [autoMark, setAutoMark] = useState(() => localStorage.getItem("classpoint_auto_mark") === "1");
  const seenSessions = useRef<Set<string>>(new Set());
  const attemptedSessions = useRef<Set<string>>(new Set());

  const summary = useQuery({ queryKey: ["my-summary"], queryFn: () => api<Summary>("/attendance/my-summary") });
  const sessions = useQuery({ queryKey: ["active-sessions"], queryFn: () => api<ActiveSession[]>("/attendance-sessions/active"), refetchInterval: 5000 });
  const lectures = useQuery({ queryKey: ["today-lectures"], queryFn: () => api<Lecture[]>("/schedules/today"), refetchInterval: 30000 });

  const mark = useMutation({
    mutationFn: (payload: { sessionId: string; latitude: number; longitude: number; accuracy: number; faceVerificationToken: string }) =>
      api<{ message: string; course: string; date: string; timeMarked?: string; status: string }>("/attendance/mark", {
        method: "POST", body: JSON.stringify(payload),
      }),
    onSuccess: (data) => {
      setLocationError("");
      setResult({ message: data.message, course: data.course, date: data.date, time: data.timeMarked || "", status: data.status });
      queryClient.invalidateQueries();
    },
    onError: (error) => setLocationError(error instanceof ApiClientError ? error.message : "Unable to mark attendance."),
  });

  // Step 2 of attendance: after the face check issues a single-use token, verify
  // the device's location and submit both proofs together.
  const runLocationMark = useCallback((sessionId: string, faceVerificationToken: string, auto: boolean) => {
    setResult(null);
    setLocationError("");
    if (!navigator.geolocation) {
      const message = "Your browser does not support location verification. Use a modern browser with location services enabled.";
      if (auto) setAutoMessage(`Auto mark: ${message}`); else setLocationError(message);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => mark.mutate({
        sessionId,
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracy: position.coords.accuracy,
        faceVerificationToken,
      }, {
        onSuccess: () => {
          if (auto) setAutoMessage("Auto mark: attendance recorded. Your face and location were verified.");
        },
        onError: (error) => {
          const message = error instanceof ApiClientError ? error.message : "Unable to mark attendance.";
          if (auto) setAutoMessage(`Auto mark could not record attendance: ${message}`);
        },
      }),
      (error) => {
        const message = geoMessage(error);
        if (auto) setAutoMessage(`Auto mark could not verify your location: ${message}`);
        else setLocationError(message);
      },
      GEO_OPTIONS,
    );
  }, [mark]);

  // Step 1 of attendance: face identity verification. The camera check always
  // runs before location is requested, and the server rejects any mark request
  // that does not carry a valid face-verification token.
  const requestMark = useCallback((sessionId: string, auto = false) => {
    setResult(null);
    setLocationError("");
    if (auto) setAutoMessage("");
    if (!user?.faceEnrolled) {
      const message = "Face ID is not set up on your account yet. Open the Face ID page to enrol your face before marking attendance.";
      if (auto) setAutoMessage(`Auto mark: ${message}`); else setLocationError(message);
      return;
    }
    const session = sessions.data?.find((item) => item.id === sessionId);
    setFaceSession({
      id: sessionId,
      label: session ? `${session.course.courseCode} — ${session.course.courseTitle}` : "Active attendance session",
      auto,
    });
  }, [user, sessions.data]);

  const handleFaceVerified = (verification: FaceVerificationResponse) => {
    const current = faceSession;
    if (!current) return;
    setFaceSession(null);
    runLocationMark(current.id, verification.verificationToken, current.auto);
  };

  useEffect(() => {
    if (!sessions.data?.length) return;
    for (const session of sessions.data) {
      if (!seenSessions.current.has(session.id)) {
        seenSessions.current.add(session.id);
        setAlertSession(session);
      }
      if (autoMark && !attemptedSessions.current.has(session.id)) {
        attemptedSessions.current.add(session.id);
        requestMark(session.id, true);
      }
    }
  }, [sessions.data, autoMark, requestMark]);

  useEffect(() => {
    if (alertSession && !sessions.data?.some((s) => s.id === alertSession.id)) setAlertSession(null);
  }, [sessions.data, alertSession]);

  const toggleAutoMark = (value: boolean) => {
    setAutoMark(value);
    localStorage.setItem("classpoint_auto_mark", value ? "1" : "0");
    if (!value) setAutoMessage("");
  };

  return (
    <>
      <PageHeader title="Student dashboard" subtitle="Your attendance, timetable and live sessions at a glance." actions={
        <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700">
          <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={autoMark} onChange={(e) => toggleAutoMark(e.target.checked)} />
          Auto mark
        </label>
      } />
      {user && !user.faceEnrolled && (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-900">
          <div>
            <p className="font-bold">Face ID is not set up</p>
            <p className="mt-1">Enrol your face once so you can prove it is you when marking attendance.</p>
          </div>
          <Link to="/face-enrolment" className="btn-primary btn-sm"><ScanFace size={15} /> Set up Face ID</Link>
        </div>
      )}
      {alertSession && (
        <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-900">
          <p className="font-bold">ATTENDANCE IS NOW ACTIVE</p>
          <p className="mt-1">{alertSession.course.courseCode} — {alertSession.course.courseTitle} at {alertSession.classroom.name}. Mark yourself present before {formatTime(alertSession.expiryTime)}.</p>
          <button className="btn-primary mt-3 btn-sm" disabled={mark.isPending} onClick={() => requestMark(alertSession.id)}>
            <MapPin size={16} /> {mark.isPending ? "Verifying location…" : "MARK ATTENDANCE"}
          </button>
          <p className="mt-2 text-xs text-amber-800">You will complete a short face check, then your location is verified.</p>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Scheduled lectures" value={summary.data?.totalScheduled ?? "—"} icon={<CalendarDays size={18} />} />
        <StatCard label="Present" value={summary.data?.present ?? "—"} icon={<CheckCircle2 size={18} />} />
        <StatCard label="Absent" value={summary.data?.absent ?? "—"} icon={<ClipboardCheck size={18} />} />
        <StatCard label="Attendance" value={`${summary.data?.percentage ?? "—"}%`} icon={<Percent size={18} />} />
      </div>

      {autoMessage && (
        <div className="mt-5 rounded-xl border border-brand-200 bg-brand-50 px-5 py-4 text-sm text-brand-800">
          <p className="font-bold">Auto mark</p>
          <p className="mt-1">{autoMessage}</p>
        </div>
      )}

      {(result || locationError) && (
        <div className={`mt-5 rounded-xl border px-5 py-4 text-sm ${result ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-rose-200 bg-rose-50 text-rose-700"}`}>
          <p className="font-bold">{result ? "ATTENDANCE SUCCESSFULLY RECORDED" : "Attendance could not be recorded"}</p>
          <p className="mt-1">{result?.message || locationError}</p>
          {result && <p className="mt-1 text-xs">Course: {result.course} · Date: {formatDate(result.date)} · Time marked: {formatTime(result.time)} · Status: {result.status}</p>}
        </div>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <section className="card-pad">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="section-title">Active attendance sessions</h2>
            <MapPin size={18} className="text-brand-600" />
          </div>
          {sessions.isLoading ? <Spinner /> : !sessions.data?.length ? (
            <EmptyState title="No active session" message="When a representative activates attendance, the session will appear here." />
          ) : (
            <div className="space-y-3">
              {sessions.data.map((session) => (
                <div key={session.id} className="rounded-lg border border-brand-100 bg-brand-50/60 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold text-slate-900">{session.course.courseCode} — {session.course.courseTitle}</p>
                      <p className="muted mt-1">{session.classroom.name} · Started {formatTime(session.startTime)} · Closes {formatTime(session.expiryTime)}</p>
                    </div>
                    <Badge value="ACTIVE" />
                  </div>
                  <button className="btn-primary mt-4" disabled={mark.isPending} onClick={() => requestMark(session.id)}>
                    <MapPin size={16} /> {mark.isPending ? "Verifying location…" : "MARK ATTENDANCE"}
                  </button>
                  <p className="muted mt-2 text-xs">Pressing this button opens the face check first; your location is requested only after your face is verified. With Auto mark on, the face check opens automatically when a new session starts.</p>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="card-pad">
          <h2 className="section-title mb-4">Today’s timetable</h2>
          {lectures.isLoading ? <Spinner /> : !lectures.data?.length ? (
            <EmptyState title="No lectures today" message="Enjoy the day, or check your timetable for upcoming dates." />
          ) : (
            <div className="space-y-3">
              {lectures.data.map((lecture) => {
                const active = sessions.data?.some((s) => s.courseId === lecture.courseId);
                return (
                  <div key={lecture.scheduleId} className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 p-3.5">
                    <div>
                      <p className="font-semibold text-slate-900">{lecture.course?.courseCode} — {lecture.course?.courseTitle}</p>
                      <p className="muted mt-1">{formatTime(lecture.startTime)} – {formatTime(lecture.endTime)} · {lecture.classroom?.name || "TBA"}</p>
                    </div>
                    {lecture.cancelled ? <Badge value="CANCELLED" /> : active ? <Badge value="ACTIVE">Session active</Badge> : <Badge value="PENDING">Not active</Badge>}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {faceSession && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/60 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label="Face verification">
          <div className="card-pad relative my-auto w-full max-w-lg">
            <button
              type="button"
              className="absolute right-3 top-3 rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              onClick={() => setFaceSession(null)}
              aria-label="Close face verification"
            >
              <X size={18} />
            </button>
            <p className="pr-8 text-xs font-semibold uppercase tracking-wide text-brand-700">Attendance · {faceSession.label}</p>
            <div className="mt-3">
              <FaceCapture
                purpose="ATTENDANCE"
                sessionId={faceSession.id}
                title="Verify it is you"
                description="Complete the short liveness check. Your face is matched only against the face enrolled on your account; your location is checked next."
                startLabel="Start face verification"
                onResult={(value) => handleFaceVerified(value as FaceVerificationResponse)}
                onCancel={() => setFaceSession(null)}
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export function StudentCoursesPage() {
  const courses = useQuery({ queryKey: ["courses"], queryFn: () => api<Course[]>("/courses") });
  return (
    <>
      <PageHeader title="My courses" subtitle="Courses you are enrolled in for the current semester." />
      {courses.isLoading ? <Spinner /> : !courses.data?.length ? <EmptyState title="No courses yet" message="Ask your course representative to enrol you." /> : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {courses.data.map((course) => (
            <div key={course.id} className="card-pad">
              <div className="flex items-center gap-2 text-brand-700"><BookOpen size={17} /><span className="text-xs font-bold tracking-wide">{course.courseCode}</span></div>
              <h3 className="mt-3 font-semibold text-slate-900">{course.courseTitle}</h3>
              <p className="muted mt-1">{course.department?.name || "Department not set"} · {course.creditHours} credits</p>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export function StudentTimetablePage() {
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const lectures = useQuery({ queryKey: ["timetable", date], queryFn: () => api<Lecture[]>(`/schedules/today?date=${date}`) });
  return (
    <>
      <PageHeader title="Lecture timetable" subtitle="Recurring weekly schedule with cancellations and room changes applied." actions={
        <input type="date" className="input w-auto" value={date} onChange={(e) => setDate(e.target.value)} />
      } />
      {lectures.isLoading ? <Spinner /> : !lectures.data?.length ? <EmptyState title="No lectures on this date" /> : (
        <div className="card overflow-hidden">
          <table className="w-full">
            <thead><tr><th className="th">Course</th><th className="th">Time</th><th className="th">Classroom</th><th className="th">Status</th></tr></thead>
            <tbody>
              {lectures.data.map((l) => (
                <tr key={l.scheduleId}>
                  <td className="td font-medium">{l.course?.courseCode} — {l.course?.courseTitle}</td>
                  <td className="td">{l.startTime} – {l.endTime}</td>
                  <td className="td">{l.classroom?.name || "—"}</td>
                  <td className="td">{l.cancelled ? <Badge value="CANCELLED" /> : <Badge value="ACTIVE">Scheduled</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function StudentHistoryPage() {
  const [courseId, setCourseId] = useState("");
  const courses = useQuery({ queryKey: ["courses"], queryFn: () => api<Course[]>("/courses") });
  const records = useQuery({
    queryKey: ["my-records", courseId],
    queryFn: () => api<Record[]>(`/attendance/my-records${courseId ? `?courseId=${courseId}` : ""}`),
  });
  return (
    <>
      <PageHeader title="Attendance history" subtitle="Your present, absent, excused and cancelled records." actions={
        <select className="input w-auto" value={courseId} onChange={(e) => setCourseId(e.target.value)}>
          <option value="">All courses</option>
          {courses.data?.map((c) => <option key={c.id} value={c.id}>{c.courseCode}</option>)}
        </select>
      } />
      {records.isLoading ? <Spinner /> : !records.data?.length ? <EmptyState title="No attendance records yet" /> : (
        <div className="card overflow-hidden">
          <table className="w-full">
            <thead><tr><th className="th">Date</th><th className="th">Course</th><th className="th">Time marked</th><th className="th">Status</th></tr></thead>
            <tbody>
              {records.data.map((r) => (
                <tr key={r.id}>
                  <td className="td">{formatDate(r.attendanceDate)}</td>
                  <td className="td">{r.course.courseCode} — {r.course.courseTitle}</td>
                  <td className="td">{formatTime(r.markedAt || r.session.startTime)}</td>
                  <td className="td"><span className={statusBadge(r.status)}>{r.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function StudentCorrectionsPage() {
  const queryClient = useQueryClient();
  const records = useQuery({ queryKey: ["my-records"], queryFn: () => api<Record[]>("/attendance/my-records") });
  const [recordId, setRecordId] = useState("");
  const [requestedStatus, setRequestedStatus] = useState("PRESENT");
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const submit = useMutation({
    mutationFn: () => api("/corrections", { method: "POST", body: JSON.stringify({ attendanceRecordId: recordId, requestedStatus, reason }) }),
    onSuccess: () => { setMessage("Correction request submitted for review."); setError(""); setReason(""); queryClient.invalidateQueries(); },
    onError: (e) => setError(e instanceof ApiClientError ? e.message : "Request failed."),
  });

  return (
    <>
      <PageHeader title="Correction requests" subtitle="Ask an authorised reviewer to correct an attendance record." />
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="card-pad">
          <h2 className="section-title mb-4">Request a correction</h2>
          {error && <ErrorBox message={error} />}
          {message && <div className="mb-4 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{message}</div>}
          <div className="space-y-4">
            <div><label className="label">Attendance record</label>
              <select className="input" value={recordId} onChange={(e) => setRecordId(e.target.value)}>
                <option value="">Select a record</option>
                {records.data?.map((r) => <option key={r.id} value={r.id}>{formatDate(r.attendanceDate)} — {r.course.courseCode} ({r.status})</option>)}
              </select>
            </div>
            <div><label className="label">Request status</label>
              <select className="input" value={requestedStatus} onChange={(e) => setRequestedStatus(e.target.value)}>
                <option value="PRESENT">Present</option><option value="EXCUSED">Excused</option>
              </select>
            </div>
            <div><label className="label">Reason</label><textarea className="input min-h-28" value={reason} onChange={(e) => setReason(e.target.value)} minLength={10} required /></div>
            <button className="btn-primary" disabled={!recordId || reason.length < 10 || submit.isPending}>{submit.isPending ? "Submitting…" : "Submit request"}</button>
          </div>
        </section>
        <CorrectionList />
      </div>
    </>
  );
}

function CorrectionList() {
  const items = useQuery({ queryKey: ["my-corrections"], queryFn: () => api<Array<{ id: string; status: string; reason: string; attendanceRecord: { course: { courseCode: string }; attendanceDate: string } }>>("/corrections") });
  return (
    <section className="card-pad">
      <h2 className="section-title mb-4">Your requests</h2>
      {items.isLoading ? <Spinner /> : !items.data?.length ? <EmptyState title="No correction requests" /> : (
        <div className="space-y-3">
          {items.data.map((item) => (
            <div key={item.id} className="rounded-lg border border-slate-200 p-3.5">
              <div className="flex justify-between gap-2"><p className="font-medium">{item.attendanceRecord.course.courseCode} · {formatDate(item.attendanceRecord.attendanceDate)}</p><Badge value={item.status} /></div>
              <p className="muted mt-1">{item.reason}</p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
