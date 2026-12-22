# CLASSPOINT — Smart Attendance System

**Accurate Attendance. Verified Presence. Smarter Classrooms.**

CLASSPOINT is a full-stack, GPS-verified student attendance platform for universities and colleges. It provides one integrated application with role-based interfaces for students, course representatives, university administrators and super administrators.

The backend runs as **one bundled Vercel Function** (`api/index.ts`) with serverless API routes. Data lives in **Supabase PostgreSQL** via Prisma. The student and admin workspaces are deployed as two separate Vercel projects (see section 6). A scheduled GitHub Actions workflow calls the secret-protected cron endpoint every 5 minutes to finalise expired attendance sessions and record absences automatically.

---

## 1. Technology stack

| Layer | Technology |
|---|---|
| Frontend | React 18, TypeScript, Vite 6, Tailwind CSS 3, React Router, TanStack Query, Lucide React |
| Backend | Vercel Node.js Functions (single `fetch` handler), TypeScript, Zod |
| Database | Supabase PostgreSQL + Prisma ORM; SQLite for local development/tests |
| Auth | Argon2id password hashes, HttpOnly SameSite session cookies, DB-backed sessions with sliding expiry, TOTP MFA for staff, lockout and session revocation |
| Identity verification | On-device face engine (`@vladmandic/face-api`, lazy-loaded), server-issued liveness challenges (blink twice, turn right, look straight), AES-256-GCM encrypted face templates, 1:1 face match + single-use verification tokens |
| GPS | Browser Geolocation API + server-side Haversine distance verification (checked only after face verification) |
| Realtime | Optional Supabase Realtime on a non-sensitive live counter table; 5-second API polling fallback |
| Exports | CSV, real XLSX (ZIP/XML via `fflate`), PDF (lightweight built-in generator) |
| Scheduling | GitHub Actions schedule (`*/5 * * * *`) calling the secret-protected `/api/cron/finalise-expired-sessions` function (Vercel Hobby allows daily crons only) |

---

## 2. Quick start (local development)

```bash
cd D:/ATTENDANCE
npm install
npm run db:postgres:generate   # Prisma client for Supabase, using values from .env
npm run dev:api                # terminal 1: API on http://localhost:3001
npm run dev:student            # terminal 2: student app on http://student.localhost:5173
npm run dev:admin              # terminal 3: admin app on http://admin.localhost:5174/admin.html
```

Open the two apps at:

- **Student app:** http://student.localhost:5173
- **Admin app:** http://admin.localhost:5174/admin.html

Use the `student.localhost` and `admin.localhost` hostnames (not plain `localhost`) so each app gets an independent session cookie. This lets the same person stay signed in as a course representative in the admin app and as a student in the student app at the same time, in two tabs or two devices.

Because `.env` points at Supabase, **do not run `npm run db:seed`** unless you explicitly want demo data in that project. The seed script is intended for the isolated SQLite database used by tests.

Current accounts in Supabase:

| Role | Email | Password |
|---|---|---|
| Super admin | `emmanueldarko1181@gmail.com` | `Cp!Ra6KJQD5SsbNMph_9A` |
| Course representative (assigned to all courses) | `rep@classpoint.test` | `Rep@12345` |
| Student | `student@classpoint.test` | `Student@123` |

Registered courses: `WAD301` Web Application Development, `AI301` Artificial Intelligence, `PM301` Project Management, `EBS301` E-Business, `ENT301` Entrepreneurship, plus `234` / `2341` created during UI testing. Each has a recurring weekly lecture in the timetable.

The seed script refuses to run against `NODE_ENV=production` unless `ALLOW_SEED=yes` is explicitly set. Production users and courses are created through the admin APIs, never hardcoded.

### Two-workspace workflow

- The **student app** has no session-activation controls at all. It offers registration, dashboard, **Face ID**, courses, timetable, attendance history, corrections, notifications, profile & security, and the privacy notice.
- The **admin app** is for course representatives, university admins and super admins. It has no public registration link; accounts are provisioned by an administrator. University admins and super admins also get **Institution Admin** with tabs for **Student registry**, **Identity reviews**, **Accounts & access** (verify email, suspend/disable/reactivate), **Security logs** (authentication, biometric, audit) and the existing structural management screens.
- After signing in to the admin app, click **TAKE ATTENDANCE** on the dashboard or in the sidebar. **Course reps, university admins and super admins can pick any course** (not only courses assigned to them). Choose the course, date and a scheduled lecture, or select **Ad-hoc lecture (not on timetable)** to open attendance for a course on any day without a timetable entry. It captures the representative's GPS and opens the session immediately with a configurable duration — it does not wait for the timetable start time, so delayed or early lectures work.
- The admin app uses hash routing, so correct deep links look like `http://admin.localhost:5174/admin.html#/take-attendance`. A URL such as `/take-attendance` without `/admin.html#` will open the student app and show 404.
- If the device reports accuracy worse than `gps_accuracy_threshold_m`, activation is rejected. The code default is **25 m**; this deployment has been set to **200 m** to accommodate real device accuracy (some devices report 130 m or worse indoors). The error now shows the actual reading and the allowed maximum. The Take Attendance page displays the captured coordinates/accuracy and offers **Retry location capture** or **Use the classroom’s saved coordinates** as a fallback. A super admin can raise the threshold in **Platform Admin → System settings** after testing real device accuracy.
- **Geofence accuracy tolerance:** consumer GPS is often only accurate to tens of metres, so a strict 5.15 m radius would reject students who are physically in the classroom. The server therefore adds the reported GPS accuracy to the radius when checking distance (effective radius = classroom radius + reported accuracy). This is controlled by the `geofence_accuracy_tolerance` system setting (`1` = on, default; `0` = strict radius only). The outside-range error now shows the measured distance, base radius, tolerance and effective radius so rejections are diagnosable.
- **Classroom coordinates matter:** the geofence is centred on the coordinates captured when the representative starts attendance, or on the classroom's saved coordinates if that fallback is used. Set real coordinates in **Classroom Settings** (open the app, go to Classroom Settings, click **Use my location** while standing in the classroom, then save — you can also **Edit** an existing classroom). Do not leave the placeholder coordinates (`5.6037, -0.187`) in place; a session started with those rejects students who are actually in a different location. When using the "saved coordinates" fallback on Take Attendance, the page shows the exact saved point and radius for confirmation before you activate.
- When a session starts, **every student enrolled in that course is notified automatically** (in-app notification + unread badge) and the active session is **pulled into their student app automatically** — they do not need to search for the course. The global **ATTENDANCE IS NOW ACTIVE** banner appears on every student page within five seconds, with a **MARK ATTENDANCE** button. Verification happens entirely on the server.
- The student dashboard also has an **Auto mark** toggle (saved in browser storage). When enabled and the student is on the app, a newly started session automatically opens the face check (blink once, look straight); after the face is verified the app requests location and marks the student present if they are inside the classroom geofence and the GPS reading is accurate enough. Failures are shown clearly and do not retry endlessly for the same session. A student who has not enrolled a face is prompted to do so from the dashboard or the **Face ID** page.
- Live present counts appear in the admin app within five seconds (or immediately when Supabase Realtime is configured).

---

## 3. Environment variables

Copy `.env.example` to `.env`. Never commit a real `.env` file.

| Variable | Public/private | Purpose |
|---|---|---|
| `DATABASE_URL` | **Private** | Supabase Postgres **pooled** connection (Transaction pooler, port 6543). Must include `pgbouncer=true` so Prisma does not reuse prepared statements across pooler connections. Used by Prisma at runtime. |
| `DIRECT_URL` | **Private** | Supabase Postgres **direct/session** connection (port 5432). Used only by `prisma migrate deploy`. |
| `SUPABASE_URL` | Public | Supabase project URL. Only used for optional Realtime. |
| `SUPABASE_ANON_KEY` | Public | Supabase anon key. Only exposed through `/api/config` for the optional Realtime subscription. |
| `CRON_SECRET` | **Private** | Random 32+ character value. The scheduler (GitHub Actions workflow) sends it as `Authorization: Bearer <CRON_SECRET>` to `/api/cron/finalise-expired-sessions`. |
| `APP_URL` | Public | Canonical origin, e.g. `https://classpoint.vercel.app`. Used for origin checks and reset links. |
| `ALLOWED_ORIGINS` | Private/Optional | Comma-separated extra origins accepted for state-changing requests, e.g. Vercel preview URLs or the two local workspaces. In development, `localhost`, `127.0.0.1` and `*.localhost` are accepted automatically. |
| `PASSWORD_RESET_WEBHOOK_URL` | **Private** | Optional HTTPS webhook that receives password-reset emails. |
| `PASSWORD_RESET_WEBHOOK_SECRET` | **Private** | Optional bearer secret for the reset webhook. |
| `BIOMETRIC_ENCRYPTION_KEY` | **Private** | 32-byte key (64 hex chars from `openssl rand -hex 32`, or base64) used to encrypt face templates with AES-256-GCM. **Required in production** — without it face enrolment/verification return `BIOMETRIC_NOT_CONFIGURED`. |
| `RESEND_API_KEY` | **Private/Optional** | Resend API key for verification-code and password-reset emails. |
| `EMAIL_FROM` | Private/Optional | Verified sender address for Resend, e.g. `CLASSPOINT <no-reply@yourdomain>`. |
| `EMAIL_WEBHOOK_URL` / `EMAIL_WEBHOOK_SECRET` | **Private/Optional** | Alternative generic HTTPS email webhook receiving `{ to, subject, text, html, purpose }`. |
| `EMAIL_DEV_ECHO` | Local only | When set (or outside production) and no email sender is configured, verification codes are returned in the API response for development. In production without a sender the account stays `PENDING_VERIFICATION` until an administrator verifies the email. |
| `PASSWORD_BREACH_CHECK` | Optional | Set to `off` to disable the Have-I-Been-Pwned k-anonymity breach check (on by default; disabled automatically in tests). |
| `PORT` | Local only | Local API port, default `3001`. |
| `NODE_ENV` | Local only | `development` locally; Vercel sets `production`. |

No Supabase service-role key is used or stored. All privileged database access happens inside serverless functions.

---

## 4. Database setup

### Supabase

1. Create a Supabase project.
2. Copy the **Transaction pooler** connection string into `DATABASE_URL` (port 6543) and append `pgbouncer=true` to the query string (for example `.../postgres?sslmode=require&pgbouncer=true`). Without this, Prisma fails with `prepared statement "s0" already exists`.
3. Copy the **Session pooler** connection string into `DIRECT_URL` (port 5432). The direct `db.<ref>.supabase.co` host may resolve to IPv6 only on some networks; the session pooler works over IPv4 and still supports the session-level advisory locks used by Prisma migrations.
4. Apply the schema and policies:

```bash
npx prisma migrate deploy --schema prisma/schema.prisma
npx prisma db execute --file supabase/policies.sql --schema prisma/schema.prisma
```

### Connected project

The project currently configured in `.env` is `abbdnubevtexiahfgmlo` (West EU / Ireland), URL `https://abbdnubevtexiahfgmlo.supabase.co`. The initial migration and `supabase/policies.sql` have been applied. Smoke test result: **20 base tables, 1 RLS policy, 1 Realtime publication entry, 0 users**. No demo data was inserted.

`supabase/policies.sql` enables RLS on every business table and revokes direct `anon`/`authenticated` access. Only `AttendanceLiveCount` is readable, because it contains a session id and a present count — no student identity or location. Direct PostgREST access to attendance records is therefore impossible; the API enforces RBAC.

### Local SQLite

`npm run db:sqlite` generates `prisma/schema.sqlite.prisma` from `prisma/schema.prisma`, pushes it to `prisma/dev.db` and regenerates the Prisma client. The SQLite database is gitignored.

---

## 5. Commands

| Command | Purpose |
|---|---|
| `npm run dev:api` | Local API server (TypeScript) |
| `npm run dev:student` | Student frontend on port 5173 |
| `npm run dev:admin` | Admin frontend on port 5174 (`/admin.html`) |
| `npm run typecheck` | Backend and frontend TypeScript checks |
| `npm run build` | Prisma generate + migrate deploy + production Vite build (Vercel build) |
| `npm run build:local` | Frontend-only production build (both workspaces) |
| `npm run build:student` | Frontend-only production build of the student app only (`dist/index.html`) |
| `npm run build:admin` | Frontend-only production build of the admin app only (`dist/index.html`) |
| `npm test` | Reset test DB, generate client, run all Vitest tests; `posttest` restores the Postgres client for Supabase |
| `npm run size` | Project-size and deployment-size report |

---

## 6. Vercel deployment (two apps, two projects)

CLASSPOINT is deployed as two independent Vercel projects backed by the **same Supabase database**. Each project is a complete full-stack deployment (its own frontend plus the bundled `api/index.ts` Function), so each app has its own origin and its own host-only session cookie.

| GitHub repo | Vercel project | `APP_TARGET` | Serves at `/` |
|---|---|---|---|
| `emmanueldarko-lab/classpoint-student` | `classpoint-student` | `student` | Student app (`index.html`) |
| `emmanueldarko-lab/classpoint-admin` | `classpoint-admin` | `admin` | Admin app (`admin.html`, emitted as `dist/index.html`, hash routes) |

- `APP_TARGET` in `vite.config.ts` selects the workspace: `student` builds only `index.html`, `admin` builds only `admin.html` and renames it to `dist/index.html`, and unset builds both pages for local use (`npm run build:local`).
- Both `vercel.json` files run `prisma generate && prisma migrate deploy && vite build` and rewrite `/api/*` to the single bundled Function `api/index.ts` (`maxDuration` 60 s). `api/index.ts` keeps the deployment inside the Hobby plan's 12-function limit.
- `D:\ATTENDANCE` is the student repo; `D:\ATTENDANCE-admin` is the admin repo (identical source, only `vercel.json` differs: `APP_TARGET=admin` and no cron workflow).

### Environment variables (per Vercel project, Production)

| Variable | Student project | Admin project |
|---|---|---|
| `DATABASE_URL` | Supabase transaction pooler (`pgbouncer=true`) | same |
| `DIRECT_URL` | Supabase session pooler (port 5432) for `prisma migrate deploy` | same |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | Realtime + `/api/config` | same |
| `APP_URL` | `https://classpoint-student.vercel.app` | `https://classpoint-admin.vercel.app` |
| `ALLOWED_ORIGINS` | `https://classpoint-student.vercel.app,https://classpoint-admin.vercel.app` | same |
| `CRON_SECRET` | random 48-hex secret (cron endpoint + GitHub Actions secret) | not needed |
| `BIOMETRIC_ENCRYPTION_KEY` | `openssl rand -hex 32` — **same value in both projects** (templates are shared through one database) | same |
| `RESEND_API_KEY`, `EMAIL_FROM` (optional) | verification + reset emails; if unset, admins verify emails manually | same |

### Scheduled absence finalisation

Vercel Hobby accounts only allow **daily** cron jobs, so the `*/5 * * * *` Vercel Cron was removed from `vercel.json`. Instead, `.github/workflows/finalise-sessions.yml` in the **student** repo calls `GET https://classpoint-student.vercel.app/api/cron/finalise-expired-sessions` every 5 minutes with `Authorization: Bearer $CRON_SECRET`. Store the same value as a GitHub Actions repository secret named `CRON_SECRET` (student repo → Settings → Secrets and variables → Actions). Closing a session explicitly finalises it immediately, so the scheduled call is a safety net for sessions that expire on their own.

### Live deployments

| App | URL |
|---|---|
| Student | https://classpoint-student.vercel.app |
| Admin | https://classpoint-admin.vercel.app |

Pushes to `main` in either repo auto-deploy that project to production. Verify:

```bash
curl https://classpoint-student.vercel.app/api/health
curl https://classpoint-admin.vercel.app/api/health
```

### Optional Supabase Realtime

Set `SUPABASE_URL` and `SUPABASE_ANON_KEY`. The live attendance view subscribes to `AttendanceLiveCount` changes and invalidates the same queries that the 5-second polling refreshes. Realtime is never required for correctness.

---

## 7. How attendance verification works

1. A representative selects a scheduled lecture, captures their GPS position and accuracy, sets a duration and activates the session.
2. The server stores the session coordinates, radius, start time and expiry time. Subsequent browser state cannot change them.
3. A student presses **MARK ATTENDANCE**. The app first completes a live face check (see section 8); **only after the face is verified** does the browser request their location **at that moment**.
4. The server checks authentication, enrolment, session status, server-side expiry, duplicate records, the single-use face-verification token (valid, unused, unexpired and bound to this student and session), GPS accuracy and the Haversine distance to the session coordinates.
5. Inside the radius → `PRESENT` with `verificationResult = FACE_AND_GEOFENCE` (face match distance, verification time and liveness status are stored on the record). Outside, inaccurate, expired, duplicate or unverified → an appropriate message and no record change.
6. Outside attempts are audit-logged and can notify representatives.
7. When the session expires or is closed, enrolled students without a record are marked `ABSENT`. Cancelled lectures produce `CANCELLED` records instead and never count as absences.
8. Attendance percentage = `present / (present + absent) × 100`. Excused and cancelled lectures are displayed separately and excluded from the denominator.

Default geofence radius is approximately **5.15 m** (900 ft² as a circle). The default GPS accuracy threshold is **25 m**; both are configurable. By default the reported GPS accuracy is added to the radius as a tolerance (`geofence_accuracy_tolerance=1`) so coarse phone GPS does not produce false rejections; set it to `0` for strict radius-only checking. A reading worse than `gps_accuracy_threshold_m` is always rejected regardless of radius.

**GPS can be spoofed.** CLASSPOINT implements server-side validation, accuracy checks, expiry checks, duplication prevention, rate limiting and suspicious-attempt logging. It does not claim GPS alone is perfect proof of physical presence. Dynamic QR or Bluetooth classroom verification can be added later. Identity is protected separately by the mandatory face verification described in section 8: a student's password alone is not enough to mark attendance.

---

## 8. Identity and biometric verification

CLASSPOINT requires every student to prove **who they are** before attendance can be marked. Knowing a student's password is not enough: the student must pass a live facial check that matches the face enrolled on their own account, and only then is their GPS location verified. All enforcement is server-side.

### Roles and account states

- Four roles: `STUDENT`, `COURSE_REPRESENTATIVE`, `UNIVERSITY_ADMIN`, `SUPER_ADMIN`. Users cannot change their own role (`SELF_ROLE_CHANGE`), the last active super admin cannot be demoted, disabled or suspended, and the super admin role is never available through public registration.
- Account states: `PENDING_VERIFICATION`, `ACTIVE`, `SUSPENDED`, `DISABLED`, `LOCKED`. Only `ACTIVE` accounts can sign in. Suspending or disabling an account revokes every active session immediately.
- Staff accounts (`COURSE_REPRESENTATIVE`, `UNIVERSITY_ADMIN`, `SUPER_ADMIN`) can enable TOTP multi-factor authentication from **Profile & security**.

### Student registration (7 stages)

1. **Student details** — full name, student ID, email, phone, password + confirmation, department, programme, level, academic year, semester and a data-protection confirmation (`POST /api/auth/register/start`). Student IDs must be **8–10 digits**, typed either plainly (`23210060`) or as `PUIT/23210060`; both forms are canonicalised to `PUIT/<digits>` so they resolve to the same unique account. Invalid formats are rejected with a clear message before the registry check.
2. **Student ID verification** — the student ID and name are checked against the authorised university register (`StudentRegistryEntry`, managed in the admin app under **Student registry**; single add or CSV bulk import). Unknown, inactive or name-mismatched IDs are rejected with “We could not verify your Student ID. Please check your details or contact the university administrator.” A student ID can only be registered once: the database UNIQUE constraint makes concurrent attempts race-safe and duplicates return “Registration failed. This Student ID has already been registered by another user.”
3. **Email verification** — a 6-digit code (hashed at rest, 15-minute expiry, 5 attempts, resend) must be entered before activation (`POST /api/auth/register/verify-email`). Delivery uses Resend, a generic webhook, or — when no sender is configured — the **admin-verified fallback**: the account stays `PENDING_VERIFICATION` until an administrator presses **Verify email** in **Accounts & access**. In development the code is echoed to the browser.
4. **Password policy** — at least 10 characters with upper, lower, number and special character; common passwords, keyboard/number sequences, 4+ repeated characters and personal information are rejected, and the Have-I-Been-Pwned range API is checked (k-anonymity; the password is never sent). Passwords are hashed with **Argon2id** (19 MiB, t=2, p=1); legacy bcrypt hashes are upgraded on next sign-in. Password recovery returns a generic response for any input, uses a single-use time-limited link, revokes all sessions and writes an audit entry.
5. **Facial enrolment** — after explicit biometric consent, the server issues a single-use liveness challenge with a fixed action sequence: **(1) blink twice, (2) turn your head to the right, (3) look directly at the camera**. The browser analyses live frames on-device (`@vladmandic/face-api`, models served from `/models/face`) and submits 128-d descriptors with pose, eye-openness and quality metrics. The server independently re-checks the sequence order, frame uniqueness (live motion), blink count, head-turn reach and return, framing, lighting, sharpness and descriptor consistency. A photo or static image cannot blink or turn.
6. **Duplicate facial identity detection** — every new template is compared with all active templates on the server. A confident match is rejected with “Registration failed. This facial identity has already been registered by another user.” without revealing whose face it matches. An uncertain match (or a re-enrolment) is queued for **manual review** in the admin app and is **not** treated as fraud.
7. **Account activation** — on a clear capture the account becomes `ACTIVE` with the `STUDENT` role, an audit entry is written, a session is created and the student is taken to the dashboard. Uncertain captures leave the account pending until an administrator approves the request in **Identity reviews**.

### Sign-in and sessions

- Sign in with **student ID or email** plus password. Wrong credentials always return the same generic message.
- After 5 failed attempts (configurable) the account is locked for 15 minutes (`LOCKED`, then unlocked automatically).
- Sessions use an HttpOnly, SameSite=Lax, Secure (in production) cookie with a 12-hour sliding expiry, renewal when less than half the lifetime remains, device/IP metadata, revocation on logout, password change, suspension or disabling, a session list and “Sign out all other devices” in **Profile & security**. Verification tokens, challenges and reset links are stored only as SHA-256 hashes.

### Facial verification at attendance

1. The student presses **MARK ATTENDANCE**. The app requests a server challenge (`POST /api/biometric/challenge`) and runs the on-device liveness check (blink once, look straight).
2. `POST /api/biometric/verify` re-evaluates the evidence, compares the live face **1:1** with the face enrolled on the signed-in student's own account (default match threshold 0.55, configurable) and, on a match, issues a single-use token bound to that student and attendance session, valid for 180 seconds.
3. The browser then requests GPS. `POST /api/attendance/mark` requires the face token before it even looks at location, validates accuracy and the 5.15 m geofence, consumes the token once, and stores the face match distance, verification time and liveness status on the attendance record (`verificationResult = FACE_AND_GEOFENCE`, `source = STUDENT_FACE_GPS`).
4. A mismatch returns “Face verification failed…” and **never suspends the account**. Missing, reused, expired or wrong-session tokens are rejected. A failed liveness check or poor framing returns a specific retry message.
5. With **Auto mark** on, the face check opens automatically when a new session starts — it still requires the live blink and pose actions.

### Recovery, re-enrolment and alternative verification

- **Re-enrolment** (e.g. a significant change in appearance) is requested from the **Face ID** page. It always goes to **Identity reviews**; the existing template stays active until an administrator approves, at which point duplicate checks run again and the old template is replaced.
- **Recovery requests** from the Face ID page are stored in the same **Identity reviews** queue (reason `RECOVERY`, with the student's explanation), notify active administrators, and are audit-logged. Approving one resets (revokes) the stored face reference so the student can enrol again through the normal capture and duplicate-face checks; rejecting it leaves the current reference untouched. A successful re-enrolment closes any open recovery request automatically.
- **Assisted attendance**: a course representative can record an authorised manual attendance (`POST /api/attendance/manual-record`, source `MANUAL_CORRECTION`, reason required) for a student who cannot verify their face, for example after confirming identity in person. A failed face check never blocks this route.

### Data, privacy and security

- Tables: `User` (identity, status, consent timestamps), `BiometricProfile` (encrypted template, provider, quality/liveness scores, enrolment status), `AuthSession`, `AuthenticationLog`, `BiometricVerificationLog`, plus `BiometricChallenge`, `FaceVerificationToken`, `BiometricEnrolmentRequest`, `EmailVerificationCode`, `MfaChallenge`, `StudentRegistryEntry` and the existing `AuditLog`.
- **No raw images or videos are ever uploaded or stored.** Only encrypted mathematical templates (`AES-256-GCM`, key from `BIOMETRIC_ENCRYPTION_KEY`) and comparison results are stored.
- Templates are never returned by any API — not to students and not to administrators. `/api/biometric/status` returns only enrolment metadata.
- Biometric consent is captured before enrolment (`consentAcceptedAt`, `biometricConsentAt`) and the privacy notice is at `/privacy` (in-app: **Face ID → Privacy notice**). Processing follows the **Ghana Data Protection Act 2012 (Act 843)**; the notice documents purpose, lawful basis, retention, access restrictions, rights and the alternative verification route.
- Every authentication, biometric and administrative event is recorded in `AuthenticationLog`, `BiometricVerificationLog` and `AuditLog`, viewable in the admin app under **Security logs** (the full audit log is restricted to super admins).

### Face engine and deployment notes

- The face engine runs entirely in the browser: `@vladmandic/face-api` is loaded lazily as its own chunk and the three model files (~7 MB total) are static assets in `public/models/face/`. No ML models are bundled into the serverless function.
- The capture loop only runs the lightweight face detector and landmark model on each frame, so it keeps up with a live blink; the heavier 128-d recognition model runs only for the frames kept as evidence. Eye openness is measured relative to an adaptive baseline and blink thresholds are deliberately sensitive, so even a small or partial blink registers — in different lighting, eye shapes and webcam frame rates. The capture overlay shows live feedback (blinks counted, eye-openness %, head-turn angle, fps).
- The server never trusts the browser: it issues the action sequence, verifies that the challenge is unused and unexpired, and re-runs all liveness and quality checks itself.
- `BIOMETRIC_ENCRYPTION_KEY` is required in production; without it the biometric endpoints return `BIOMETRIC_NOT_CONFIGURED`. Changing the key makes existing templates unreadable, so students would need to re-enrol.

---

## 9. Roles and scope

| Role | Can do |
|---|---|
| Student | Register through the verified multi-stage flow, sign in with student ID or email, enrol/manage Face ID, view courses/timetable/history/percentage, mark face-verified + GPS-verified attendance, request corrections, manage active sessions, password and MFA, update profile |
| Course representative | Take attendance (open/close sessions) for **any selected course**, manage assigned courses and students, recurring timetables, classrooms, live attendance, records, exports, correction reviews, record authorised assisted attendance for students who cannot verify their face |
| University admin | Institution-wide courses, users, semesters, departments, representative assignments, reports, take attendance for any course, **student registry**, **email verification**, **account suspension/disabling**, **identity enrolment reviews**, security logs |
| Super admin | Everything above plus user roles, system settings (including face match/duplicate/review thresholds, lockout and token lifetimes) and the full audit log |

Course representatives can **take attendance for any course they select** (operational action). Other administrative actions (editing schedules, reports, manual records) remain restricted to courses in `course_administrators`. Students see only their own records. Identity administration (registry, account status, enrolment reviews, security logs) is limited to `UNIVERSITY_ADMIN` and `SUPER_ADMIN`.

---

## 10. Automated tests

`npm test` runs tests covering:

- Multi-stage registration (details → registry check → email code → face enrolment → activation), duplicate student IDs including concurrent attempts, unknown/mismatched registry IDs, password policy, pending accounts blocked, login by student ID or email, lockout, TOTP MFA for staff, password reset with session revocation, generic password-recovery responses, logout and self-role-change protection
- Role-based access: students cannot activate attendance or reach identity-admin endpoints, representatives cannot administer unassigned courses
- Face enrolment liveness: static frames, printed-photo style (no blink), missing head turn, out-of-order actions, bad framing, inconsistent faces — and a successful retry
- Duplicate face rejection with the exact user-facing message and no identity leak, uncertain-match manual review (approve/reject), re-enrolment approval flow with template replacement
- Attendance: another student's face fails despite the correct password and the account is not suspended; missing/invalid/used/expired tokens rejected; geofence enforced after face verification; inside/outside geofence, poor accuracy, expired sessions, duplicates, non-enrolment
- Account states: suspended and disabled accounts blocked and sessions revoked; revoked session cookies rejected
- Biometric data is never exposed through APIs; authentication, biometric and audit logs are written and readable by the right roles; recovery requests and authorised assisted attendance
- Recurring weekly schedules, cancellations, temporary classroom changes, historical-record immutability
- Absence finalisation, idempotence, cancelled lectures, records available without login, early closure
- Unauthenticated access, private env exposure, origin checks, course scope
- Client capture loop (scripted 30 fps webcam): blink-twice → turn-right → look-straight evidence passes the server liveness rules, single-blink attendance capture, and small partial blinks / single-frame quick blinks
- Student ID format: `PUIT/23210060` and plain-digit equivalents canonicalise to the same unique ID; invalid formats are rejected on registration and registry writes

Latest verified run: **8 test files, 54 tests passed** (`DATABASE_URL=file:./test.db npx vitest run`: absence 5, attendance 6, auth 12, capture-loop 3, identity 13, security 7, student-id 3, timetable 5). Both TypeScript projects (`tsconfig.json`, `tsconfig.app.json`) typecheck clean and `vite build` succeeds with the face engine emitted as a separate lazy chunk.

---

## 11. Project-size report

Measured with `npm run size` on this workspace:

| Metric | Value |
|---|---|
| Total directory size | **482.28 MB** |
| Source/repo size (excl. `node_modules`, `dist`, `.git`) | **8.39 MB** |
| Dependencies (`node_modules`) | **464.76 MB** |
| Production build (`dist/`) | **8.94 MB** |
| Estimated Vercel upload (per `.vercelignore`) | **7.35 MB** |
| 500 MB ceiling | **PASS** |
| 490 MB target | **PASS** |

The production build includes the face models (`public/models/face`, ~6.8 MB) and the lazily loaded face engine chunk (~1.3 MB, ~340 KB gzipped). Largest individual files in `node_modules` are the Prisma/Windows query and schema engines (~20 MB each) and esbuild binaries (~10–11 MB). They live in `node_modules`, are not committed, and are installed fresh by the platform. `node_modules`, `dist`, `.env`, `prisma/dev.db`, `prisma/test.db` and logs are gitignored.

---

## 12. External configuration still required

The code is complete and builds locally. To run it in production you must supply:

1. A Supabase project with `DATABASE_URL` and `DIRECT_URL`.
2. The Prisma migrations applied (including `20261222000000_identity_verification` and `20261222010000_recovery_requests`) and `supabase/policies.sql` executed.
3. Vercel environment variables listed in sections 3 and 6 — including **`BIOMETRIC_ENCRYPTION_KEY`** (same value on both projects; already configured on the live projects).
4. A `CRON_SECRET` value (32+ random characters).
5. Optionally, an email sender (`RESEND_API_KEY` + `EMAIL_FROM`, or `EMAIL_WEBHOOK_URL`); without one, students' email addresses are verified by an administrator in **Accounts & access**.
6. Optionally, a password-reset delivery webhook; without it, reset links are not emailed (the response stays generic).
7. Institution data: departments, semesters, courses, users, enrolments, classrooms, representative assignments — and the **authorised student registry** (Student ID + full name) so students can register. Existing active accounts keep working; students without a face enrolment are prompted to enrol before marking attendance.

Nothing is mocked: all listed features use the real database and server-side logic.
