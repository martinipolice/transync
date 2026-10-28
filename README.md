# TranSync (Node.js)

This is the TranSync public-transport tracker and passenger-hailing app, ported from the ASP.NET Web Forms / VB.NET project in `../CommuteSense` to plain Node.js. It keeps the same features, pages, API actions, JSON responses and demo data:

- a public live map of routes, stops and vehicles
- passenger sign-up, hailing, and private pickup tracking
- a driver console with GPS transmission, route snapping, the GPS motion filter, ETAs and seated/standing capacity
- an admin panel for routes (from Google My Maps WKT CSV), stops, accounts and vehicles

It has no npm dependencies. The database is SQLite through Node's built-in `node:sqlite`, so there is nothing to install apart from Node.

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

These are for local development only. Change or remove them before putting the app online.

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

## Added since the ASP.NET version

- **Cancel a hail.** On My hail requests, a passenger can cancel a pending request or an accepted pickup. Cancelling an accepted pickup frees the reserved seat or standing space.
- **Unanswered hails expire.** A hail the driver doesn't answer within `PendingHailMinutes` expires with a reason shown to the passenger. Before this, an ignored hail stayed pending forever and that passenger could never hail again.
- **Deactivate and reactivate** routes and accounts from the admin tables. A deactivated route disappears from the public map and its vehicles stop transmitting. A deactivated account can't sign in, and its open sessions end on their next request. A deactivated driver's vehicle stops transmitting. Either way, open hails are closed.
- **Sign-in lockout** after repeated failed attempts on one email address.
- **Demo simulator** (`scripts/simulate.js`).

## Differences from the ASP.NET version

- **MySQL → SQLite.** Same tables and columns (`db/schema.sql`), and the demo data is copied unchanged from `database/commutesense_schema.sql` (`db/seed.sql`). Timestamps are stored as UTC ISO strings. The "one active hail per passenger" rule uses a partial unique index in place of MySQL's generated column.
- **No row locks needed.** The server is single-threaded and `node:sqlite` is synchronous, so each request's transaction finishes before the next one starts. That gives the same guarantees `SELECT ... FOR UPDATE` gave in MySQL.
- **Password hashes are unchanged** (PBKDF2-HMAC-SHA256, 120,000 iterations), so existing accounts keep their passwords.
- **Clean URLs**, with the old `.aspx` addresses redirecting.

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
