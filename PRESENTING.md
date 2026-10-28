# Presenting TranSync

This rebuild replaces the original TranSync website, which is offline. This guide covers putting it online, a demo run-through, and what to do if something fails on the day.

## 1. Put it online (free, about 15 minutes)

You need a GitHub account and a Render account (render.com, sign in with GitHub). No card is needed for the free plan.

1. Create a **private** repository on GitHub, for example `transync`. Keep it private: the README lists the demo passwords.
2. Push this folder (`commutesense-web`) to that repository. In PowerShell, from this folder:

   ```powershell
   git init
   git add .
   git commit -m "TranSync rebuild"
   git branch -M main
   git remote add origin https://github.com/YOUR-NAME/transync.git
   git push -u origin main
   ```

3. In Render, choose **New → Blueprint**, pick the repository, and confirm. Render reads `render.yaml`, which sets up a free web service with the demo buses switched on.
4. Wait for the deploy to finish (2–3 minutes). The site is at the `https://transync-….onrender.com` address Render shows.

Updates: push to `main` and Render redeploys on its own.

**How the free plan behaves:**
- It **sleeps after 15 minutes without visitors**. The first visit after that takes about a minute to load. **Open the site 5–10 minutes before presenting.**
- Every restart or redeploy **resets to the demo data**. Anything created during a rehearsal is gone the next time it wakes. For a presentation that's usually what you want.

## 2. What runs by itself

With the demo simulator on (it is, in `render.yaml`), both demo buses drive their routes non-stop:

- **BGC West 01** on the BGC Bus West loop (the route the map opens on)
- **Amadeo-Lawton 01** on the Amadeo to Lawton corridor (pick it in the route menu at the top of the map)

The simulated drivers accept a hail after about 5 seconds, and board the passenger when the bus reaches the pickup point.

If someone signs in as a demo driver, they take that bus over: it stops and waits for them. When they sign out, the simulator picks it up again within a minute.

## 3. Demo run-through

**Before starting:** open the site, check that two buses are moving (the chip at the top says "2 active vehicles"), and sign out of anything left from a rehearsal.

1. **Live map (no sign-in).** Click a bus to show its speed, next stop, ETA and seated/standing capacity. Click a stop marker to show the buses arriving at it. Switch routes with the menu at the top.
2. **Passenger.** Sign in at `/login` (`passenger@commutesense.local` / `PassengerDemo!2026`), or create an account on `/register`. Click the BGC bus and press **Hail this vehicle**. It's accepted within seconds, and the map shows the private pickup. Open **My hail requests** (the hail icon at the top) to show the request, its ETA, and the **Cancel** button.
3. **Driver.** In a second browser or a private window, sign in at `/driver-login` (`driver@commutesense.local` / `DriverDemo!2026`). This takes over the BGC bus. Show the hail list, accept/decline, the large **+ / −** passenger buttons, and the GPS switch.
4. **Admin.** Sign in at `/admin-login` (`admin@commutesense.local` / `AdminDemo!2026`). Show the route, stop, account and vehicle forms, and the tables. Deactivate a route to show it disappear from the live map, then activate it again.

### Hailing and driver GPS need a location on the route

The browser asks for the device's location. A passenger can only hail within **200 m of the route**, and a driver's GPS only counts within 200 m of their route. The routes are in Metro Manila and Cavite, so at a venue anywhere else, set the browser's location to a point on the route:

- **Chrome or Edge:** press F12, then open ⋮ → *More tools* → **Sensors**. Under *Location*, choose *Other…* and enter the coordinates below. Keep DevTools open while hailing.
- **A point ahead of the BGC bus:** pick a stop the bus hasn't reached yet. The bus loops through these stops in order:

| Stop | Latitude | Longitude |
|---|---|---|
| McKinley Stop | 14.5451003 | 121.0460774 |
| Finance Tower Stop | 14.5467040 | 121.0500661 |
| The Fort Stop | 14.5489716 | 121.0473076 |
| Net One Stop | 14.5502208 | 121.0454068 |
| 3rd Avenue Stop | 14.5533098 | 121.0464480 |

If the bus has already passed the chosen point, the app says so. Choose the next stop along. Rehearse this once before presenting.

## 4. If something fails on the day

**Plan B: run it on the laptop.** This needs Node.js 22.13 or later installed, and this folder on the laptop. In PowerShell, from this folder:

```powershell
$env:DEMO_SIMULATOR = "1"; node server.js
```

Then open http://localhost:3000/. Everything works the same. The background map tiles come from OpenStreetMap, so the laptop still needs internet; a phone hotspot is enough. Without internet, the routes, stops and buses still show, on a blank background.

**Plan C: a recording.** Record a 2–3 minute screen capture of the run-through above while everything works (Windows: Win+Alt+R with Xbox Game Bar, or the Snipping Tool's video mode). If the site and the laptop both fail, play that.

## 5. What differs from the original

The presenter should know this rebuild is not byte-for-byte the original:

- **Technology.** The original was ASP.NET Web Forms (VB.NET) on MySQL, hosted on IIS. The rebuild is Node.js with SQLite. The tables, the demo data, the pages, the API and how it behaves are the same; the original documentation (`../CommuteSense/docs/PROJECT_DOCUMENTATION.md`) describes the internals of the original code, not this one.
- **Addresses.** Pages have clean URLs (`/driver` rather than `DriverDashboard.aspx`). The old `.aspx` addresses redirect.
- **Added in the rebuild, not in the original:**
  - passengers can cancel a hail
  - unanswered hails expire after 3 minutes
  - admins can deactivate and reactivate routes and accounts
  - sign-ins lock for 15 minutes after 5 wrong passwords
  - the demo bus simulator

  If the presentation must show only the original's features, skip these in the demo.

## 6. Keep the demo safe

Anyone with the URL can open the public map. Anyone who also knows the demo passwords can sign in, take over a bus, or change data. Five wrong passwords on a demo account lock it for 15 minutes. So:
- Keep the repository private, and don't post the URL publicly before the presentation.
- If the URL has to be shared with an audience, share the map only, and use the demo accounts yourself.
