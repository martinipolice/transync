# TranSync

A rebuild of TranSync, a public-transport tracker and passenger-hailing web app. The original website went offline, so the system was rebuilt to bring it back online with the same features and design.

## Changes from the original

- Rebuilt on Node.js instead of ASP.NET / VB.NET, and uses a SQLite database instead of MySQL (same data).
- Runs on a free online host; nothing needs to be installed to use it.
- Page links look slightly different, but the old links still work.
- Same features, screens, design, rules and demo accounts as the original.
- Added: passengers can cancel a ride request.
- Added: ride requests the driver doesn't answer expire after 3 minutes.
- Added: admins can turn routes and accounts off and back on.
- Added: 5 wrong passwords lock the account for 15 minutes.
- Added: the demo buses can move by themselves (simulated); a real driver signing in takes over that bus.

## Run it

Requires Node.js 22.13 or later. Run `node server.js` and open http://localhost:3000/.
