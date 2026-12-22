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
| Auth | HttpOnly secure session cookie, bcrypt password hashes, DB-backed sessions |
| GPS | Browser Geolocation API + server-side Haversine distance verification |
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

- The **student app** has no session-activation controls at all. It only offers dashboard, courses, timetable, attendance history, corrections, notifications and profile.
- The **admin app** is for course representatives, university admins and super admins. It has no public registration link; accounts are provisioned by an administrator.
- After signing in to the admin app, click **TAKE ATTENDANCE** on the dashboard or in the sidebar. **Course reps, university admins and super admins can pick any course** (not only courses assigned to them). Choose the course, date and a scheduled lecture, or select **Ad-hoc lecture (not on timetable)** to open attendance for a course on any day without a timetable entry. It captures the representative's GPS and opens the session immediately with a configurable duration — it does not wait for the timetable start time, so delayed or early lectures work.
- The admin app uses hash routing, so correct deep links look like `http://admin.localhost:5174/admin.html#/take-attendance`. A URL such as `/take-attendance` without `/admin.html#` will open the student app and show 404.
- If the device reports accuracy worse than `gps_accuracy_threshold_m`, activation is rejected. The code default is **25 m**; this deployment has been set to **200 m** to accommodate real device accuracy (some devices report 130 m or worse indoors). The error now shows the actual reading and the allowed maximum. The Take Attendance page displays the captured coordinates/accuracy and offers **Retry location capture** or **Use the classroom’s saved coordinates** as a fallback. A super admin can raise the threshold in **Platform Admin → System settings** after testing real device accuracy.
- **Geofence accuracy tolerance:** consumer GPS is often only accurate to tens of metres, so a strict 5.15 m radius would reject students who are physically in the classroom. The server therefore adds the reported GPS accuracy to the radius when checking distance (effective radius = classroom radius + reported accuracy). This is controlled by the `geofence_accuracy_tolerance` system setting (`1` = on, default; `0` = strict radius only). The outside-range error now shows the measured distance, base radius, tolerance and effective radius so rejections are diagnosable.
- **Classroom coordinates matter:** the geofence is centred on the coordinates captured when the representative starts attendance, or on the classroom's saved coordinates if that fallback is used. Set real coordinates in **Classroom Settings** (open the app, go to Classroom Settings, click **Use my location** while standing in the classroom, then save — you can also **Edit** an existing classroom). Do not leave the placeholder coordinates (`5.6037, -0.187`) in place; a session started with those rejects students who are actually in a different location. When using the "saved coordinates" fallback on Take Attendance, the page shows the exact saved point and radius for confirmation before you activate.
- When a session starts, **every student enrolled in that course is notified automatically** (in-app notification + unread badge) and the active session is **pulled into their student app automatically** — they do not need to search for the course. The global **ATTENDANCE IS NOW ACTIVE** banner appears on every student page within five seconds, with a **MARK ATTENDANCE** button. Verification happens entirely on the server.
- The student dashboard also has an **Auto mark** toggle (saved in browser storage). When enabled and the student is on the app, a newly started session automatically requests location once and marks the student present if they are inside the classroom geofence and the GPS reading is accurate enough. Failures are shown clearly and do not retry endlessly for the same session.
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
3. A student presses **MARK ATTENDANCE**; the browser requests their location **only at that moment**.
4. The server checks authentication, enrolment, session status, server-side expiry, duplicate records, GPS accuracy and the Haversine distance to the session coordinates.
5. Inside the radius → `PRESENT`. Outside, inaccurate, expired or duplicate → an appropriate message and no record change.
6. Outside attempts are audit-logged and can notify representatives.
7. When the session expires or is closed, enrolled students without a record are marked `ABSENT`. Cancelled lectures produce `CANCELLED` records instead and never count as absences.
8. Attendance percentage = `present / (present + absent) × 100`. Excused and cancelled lectures are displayed separately and excluded from the denominator.

Default geofence radius is approximately **5.15 m** (900 ft² as a circle). The default GPS accuracy threshold is **25 m**; both are configurable. By default the reported GPS accuracy is added to the radius as a tolerance (`geofence_accuracy_tolerance=1`) so coarse phone GPS does not produce false rejections; set it to `0` for strict radius-only checking. A reading worse than `gps_accuracy_threshold_m` is always rejected regardless of radius.

**GPS can be spoofed.** CLASSPOINT implements server-side validation, accuracy checks, expiry checks, duplication prevention, rate limiting and suspicious-attempt logging. It does not claim GPS alone is perfect proof of physical presence. Dynamic QR or Bluetooth classroom verification can be added later.

---

## 8. Roles and scope

| Role | Can do |
|---|---|
| Student | Register, log in, view courses/timetable/history/percentage, mark GPS attendance, request corrections, update profile |
| Course representative | Take attendance (open/close sessions) for **any selected course**, manage assigned courses and students, recurring timetables, classrooms, live attendance, records, exports, correction reviews |
| University admin | Institution-wide courses, users, semesters, departments, representative assignments, reports, take attendance for any course |
| Super admin | Everything above plus user roles and system settings |

Course representatives can **take attendance for any course they select** (operational action). Other administrative actions (editing schedules, reports, manual records) remain restricted to courses in `course_administrators`. Students see only their own records.

---

## 9. Automated tests

`npm test` runs tests covering:

- Registration, duplicate student IDs, invalid login, role-based access
- Geofence inside/outside, poor accuracy, expired sessions, duplicates, non-enrolment
- Recurring weekly schedules, cancellations, temporary classroom changes, historical-record immutability
- Absence finalisation, idempotence, cancelled lectures, records available without login, early closure
- Unauthenticated access, student/admin boundary, private env exposure, origin checks, course scope

Latest run: **5 test files, 28 tests passed**.

---

## 10. Project-size report

Measured with `npm run size` on this workspace:

| Metric | Value |
|---|---|
| Total directory size | **475.74 MB** |
| Source/repo size (excl. `node_modules`, `dist`, `.git`) | **1.02 MB** |
| Dependencies (`node_modules`) | **473.91 MB** |
| Production build (`dist/`) | **0.81 MB** |
| Estimated Vercel upload (per `.vercelignore`) | **0.38 MB** |
| 500 MB ceiling | **PASS** |
| 490 MB target | **PASS** |

Largest individual files are Prisma/Windows query and schema engines (~18–20 MB each) and esbuild binaries (~10–11 MB). They live in `node_modules`, are not committed, and are installed fresh by the platform. `node_modules`, `dist`, `.env`, `prisma/dev.db`, `prisma/test.db` and logs are gitignored.

---

## 11. External configuration still required

The code is complete and builds locally. To run it in production you must supply:

1. A Supabase project with `DATABASE_URL` and `DIRECT_URL`.
2. The Prisma migration applied and `supabase/policies.sql` executed.
3. Vercel environment variables listed in section 3.
4. A `CRON_SECRET` value (32+ random characters).
5. Optionally, a password-reset delivery webhook; without it, reset tokens are created but no email is sent.
6. Institution data: departments, semesters, courses, users, enrolments, classrooms and representative assignments. The local seed script is for development only.

Nothing is mocked: all listed features use the real database and server-side logic.
