# TranSync (Node.js)

This is a rebuild of TranSync, a public-transport tracker and passenger-hailing app. The original was an ASP.NET Web Forms / VB.NET project on MySQL, and its website went offline. This version runs on Node.js so it can be hosted again. It keeps the same features, pages, API actions, JSON responses and demo data:

- a public live map of routes, stops and vehicles
- passenger sign-up, hailing, and private pickup tracking
- a driver console with GPS transmission, route snapping, the GPS motion filter, ETAs and seated/standing capacity
- an admin panel for routes (from Google My Maps WKT CSV), stops, accounts and vehicles

It has no npm dependencies. The database is SQLite through Node's built-in `node:sqlite`, so there is nothing to install apart from Node.

## What changed from the original

In plain terms, for anyone presenting the project:

- The system was rebuilt so it could go back online after the original website went down.
- It runs on a free online host instead of the original setup, so nothing needs to be installed; just open the link.
- Page links look slightly different, but the old links still work.
- Same features, screens, design and rules as the original, with the same demo accounts and passwords.
- **Added:** passengers can cancel a ride request.
- **Added:** ride requests the driver doesn't answer expire after 3 minutes.
- **Added:** admins can turn routes and accounts off and back on.
- **Added:** 5 wrong passwords lock the account for 15 minutes.
- **Added:** the demo buses move by themselves during a presentation. They're simulated, not real. When a real driver signs in, they take over that bus.
- Two passengers still can't book the same seat.
- The setup and technical parts of the original project paper describe the original version, not this rebuild.

The technical details are in [Added in the rebuild](#added-in-the-rebuild) and [Technical differences](#technical-differences) below.

## Run it

Requires Node.js 22.13 or later.

```bash
npm start
```

Open http://localhost:3000/. The first start creates `data/commutesense.db` and loads the demo routes, vehicles and accounts. To start over with fresh demo data, stop the server and run `npm run reset-db`.

Use `npm run dev` to restart automatically when files change. If PowerShell blocks `npm`, run `node server.js` instead.

**Presenting?** See [PRESENTING.md](PRESENTING.md) for hosting it for free, a demo run-through and a backup plan.

## Demo simulator

To see moving vehicles without a phone, start the server with the simulator built in:

```powershell
$env:DEMO_SIMULATOR = "1"; node server.js
```

It signs in as both demo drivers and drives their vehicles along their routes at each route's average speed. Set `SIM_SPEED=3` to go three times faster. Simulated drivers accept any hail after about 5 seconds and mark the passenger as boarded when the vehicle reaches the pickup point, so you can test the whole passenger flow alone. Signing in as a demo driver takes that vehicle over; the simulator resumes it about a minute after you sign out.

`node scripts/simulate.js` runs the same simulator against an already-running server. In that mode a person can't take over its vehicles; stop it first.

## Demo accounts

| Role | Sign-in page | Email | Password |
|---|---|---|---|
| Passenger | `/login` | `passenger@commutesense.local` | `PassengerDemo!2026` |
| Driver (BGC West 01) | `/driver-login` | `driver@commutesense.local` | `DriverDemo!2026` |
| Driver (Amadeo-Lawton 01) | `/driver-login` | `amadeo.driver@commutesense.local` | `AmadeoDriver!2026` |
| Administrator | `/admin-login` | `admin@commutesense.local` | `AdminDemo!2026` |

They're fine for a private demo. Keep this repository private while they're listed here, and change or remove them for any real use.

## Pages

| Page | URL | Old Web Forms URL (redirects) |
|---|---|---|
| Live map | `/` | `Default.aspx` |
| Passenger sign in / register | `/login`, `/register` | `PassengerLogin.aspx`, `PassengerRegister.aspx` |
| My hail requests | `/my-hails` | `PassengerHails.aspx` |
| Driver sign in / dashboard | `/driver-login`, `/driver` | `DriverLogin.aspx`, `DriverDashboard.aspx` |
| Admin sign in / panel | `/admin-login`, `/admin` | `AdminLogin.aspx`, `AdminDashboard.aspx` |
| Sign out | `/logout` | `Logout.aspx` |

The JSON API is at `/api?action=...` (`/Api.ashx` also works) with the same actions as before, such as `GetRoutes`, `CreateHail` and `UpdateDriverLocation`.

## Settings

The tuning values from `Web.config` are environment variables now, with the same names and defaults. They are defined in `src/config.js`: `PORT` (3000), `RouteProximityMeters`, `DriverRouteProximityMeters`, `GpsMaximumAccuracyMeters`, `GpsJitterRadiusMeters`, `GpsMaximumPlausibleSpeedKph`, `GpsRouteJumpAllowanceMeters`, `DriverSessionIdleSeconds`, `VehicleStaleSeconds`, `ReservationMinutes`, `Pbkdf2Iterations` and `SessionTimeoutMinutes`. Added in this version: `PendingHailMinutes` (3), how long a hail waits for a driver before expiring; `LoginMaxFailures` (5) and `LoginLockMinutes` (15), for sign-in lockout. `DATABASE_PATH` sets where the SQLite file lives.

## Using driver GPS on a phone

Browsers only allow location access on HTTPS or `localhost`. A phone opening `http://192.168.x.x:3000` can view the map but cannot transmit GPS. To test on a phone, put the app behind HTTPS: deploy it, or use a tunnel such as `cloudflared tunnel --url http://localhost:3000`.

## Deploying

`render.yaml` deploys it to Render's free plan with the demo simulator on; [PRESENTING.md](PRESENTING.md) has the steps. On that plan the database resets to the demo data on every restart.

For data that has to persist, any host that runs Node 22.13+ and keeps a writable disk works, for example a VPS, Render or Railway with a persistent volume, or Fly.io with a volume. Set `DATABASE_PATH` to a file on that volume. Sessions are kept in memory, as ASP.NET InProc sessions were, so run a single instance. Restarting the app signs everyone out.

## Added in the rebuild

- **Cancel a hail.** On My hail requests, a passenger can cancel a pending request or an accepted pickup. Cancelling an accepted pickup frees the reserved seat or standing space.
- **Unanswered hails expire.** A hail the driver doesn't answer within `PendingHailMinutes` expires with a reason shown to the passenger. Before this, an ignored hail stayed pending forever and that passenger could never hail again.
- **Deactivate and reactivate** routes and accounts from the admin tables. A deactivated route disappears from the public map and its vehicles stop transmitting. A deactivated account can't sign in, and its open sessions end on their next request. A deactivated driver's vehicle stops transmitting. Either way, open hails are closed.
- **Sign-in lockout** after `LoginMaxFailures` failed attempts on one email address, for `LoginLockMinutes`.
- **Demo simulator** built into the server (`DEMO_SIMULATOR=1`), or run on its own with `scripts/simulate.js`. A person signing in as a demo driver takes that vehicle over.
- **Free hosting config** (`render.yaml`) and a presenter guide ([PRESENTING.md](PRESENTING.md)).
- **Small fixes:** buses on an inactive route are hidden from the public map; the sign-in cookie is marked `Secure` over HTTPS; the server no longer clears sign-in cookies it doesn't recognise, which logged people out when two copies ran on one machine.

## Technical differences

- **ASP.NET Web Forms / VB.NET on IIS → Node.js.** No Visual Studio, IIS or NuGet packages; settings moved from `Web.config` to environment variables with the same names.
- **MySQL → SQLite.** Same tables and columns (`db/schema.sql`), and the demo data is copied unchanged from the original `database/commutesense_schema.sql` (`db/seed.sql`). The original's six migration scripts aren't needed: the new database starts with the final data. Timestamps are stored as UTC ISO strings. The "one active hail per passenger" rule uses a partial unique index in place of MySQL's generated column.
- **No row locks needed.** The server is single-threaded and `node:sqlite` is synchronous, so each request's transaction finishes before the next one starts. That gives the same guarantees `SELECT ... FOR UPDATE` gave in MySQL.
- **Password hashes are unchanged** (PBKDF2-HMAC-SHA256, 120,000 iterations), so existing accounts keep their passwords.
- **Clean URLs**, with the old `.aspx` addresses redirecting.
- **Plain HTML sign-in forms** in place of ASP.NET server controls and validators, with the same messages.
- **Not carried over:** the Visual Studio project files, compiled binaries, the MySQL migrations and the original's `tests/verify.ps1`. The original project documentation (Word/PDF) still describes the ASP.NET build; its feature descriptions and user manuals still apply.

## Layout

```
server.js        HTTP server, page routes, static files
src/api.js       API actions (from ApiHandler.vb and ReservationHelper.vb)
src/admin.js     admin actions (from AdminService.vb)
src/auth.js      sign-in, roles and the single-device driver lease (from AuthenticationHelper.vb)
src/geo.js       distance, route snapping, ETA, motion state and GPS filter
src/views.js     page HTML (from Site.Master and the .aspx pages)
src/db.js        SQLite setup; creates and seeds the database on first run
scripts/         demo simulator
public/          the original CSS and browser scripts
db/              schema and seed SQL
```
