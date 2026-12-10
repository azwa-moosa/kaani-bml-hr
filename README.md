# Cyclone Kaani staff check

A small web app for HR to check on atoll staff during the cyclone. Officers record calls to
focal points from their phones, everyone sees the same picture within a few seconds, and
management has a map and a printable summary.

It is one Node.js program with one SQLite database file. There are no packages to download,
no separate database and no cloud account. It does not need internet access to run.

## What you need

- **Node.js 22.13 or newer**, or Docker.
- A machine on the internal network that the HR team's phones and laptops can reach.

## Start it

```
cp .env.example .env        # then edit .env: set ADMIN_PASSWORD and SESSION_SECRET
npm install                 # nothing to download; it just checks your Node version
npm start
```

Open `http://<server>:3000` and sign in as `admin` with the password from `.env`.
If you did not set `ADMIN_PASSWORD`, a random one is printed once in the console on first start.

With Docker:

```
docker build -t kaani-staff-check .
docker run -d --name kaani -p 3000:3000 -v /srv/kaani-data:/app/data \
  -e ADMIN_PASSWORD='choose-one' -e SESSION_SECRET='long-random-text' kaani-staff-check
```

### Put it behind HTTPS

This app holds staff names and mobile numbers. **Serve it over HTTPS on the internal network
only.** Put it behind your usual reverse proxy (IIS, nginx, Caddy, a load balancer) with a
certificate, and do not expose port 3000 beyond the proxy. The proxy should pass
`X-Forwarded-Proto: https` so the sign-in cookie is marked secure; if it cannot, set
`COOKIE_SECURE=1`. Do not publish it to the internet.

## Settings

All optional except the first admin password. Set them in `.env` or as environment variables.

| Setting | What it does | Default |
|---|---|---|
| `PORT` | Port to listen on | `3000` |
| `SESSION_SECRET` | Protects sign-in sessions. Use a long random string. | generated and kept in `data/` |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | First admin login, used only on the very first start | `admin`, random password printed once |
| `DATA_DIR` | Where the database lives | `./data` |
| `TILE_URL` | Background map tiles. Set to nothing (`TILE_URL=`) if users cannot reach the internet. | OpenStreetMap |
| `TILE_ATTRIBUTION` | Credit shown on the map for those tiles | OpenStreetMap contributors |
| `COOKIE_SECURE` | `1` to always mark the cookie secure | off |

If map tiles cannot load, the island dots, warning areas and storm track still draw on a plain
background. Nothing else depends on the internet.

## Import the workbooks

Sign in as an admin, open **Admin**, and under **Import the workbooks** choose:

1. the regional HR call list (`.xlsx`),
2. the employee master (`.xlsx`),
3. optionally, the starting allocation (`.csv`, two columns: island or group, officer).

Press **Preview**. Nothing is saved yet. The preview shows the head-counts against the expected
figures, anything that does not match, the two "check location" people, and who will call whom.
Press **Confirm import** when it looks right.

- Only the 252 people in the call list and the staff whose Unit is `Contact Centre Addu` are
  imported. Nobody else from the master is stored.
- Without the allocation file, each island goes to whoever the workbook's `HR Focal Point`
  column names most often there, and Contact Centre Addu has no officer until you pick one.
- **Importing again is safe.** It updates names, numbers and job titles, and keeps every
  handover, note, priority, focal point and call. A copy of the database is saved to
  `data/backups/` just before each import.

## Add users

**Admin > Logins.** One login per person; there is no sign-up page.

- The import creates one entry per officer named in the allocation, **with no password**. They
  cannot sign in until you press **Edit** and set one.
- Roles: **Admin** (imports, logins, alerts, cyclone track, plus everything a caller can do),
  **Caller** (the HR officers), **Viewer** (management: map and summary only, never mobile
  numbers, the staff list or notes about individual staff).
- Tick **On the call team** for anyone who should appear in the caller dropdowns.
- People can change their own password from the button with their name, top right.

## Back up

Everything is in the `data/` folder.

- **Simplest:** stop the app and copy the `data/` folder.
- **While running:** Admin > Backup > **Download backup** gives a consistent copy of the database.
- The app also writes a copy to `data/backups/` every hour and keeps the newest 24.

To restore, stop the app, replace `data/kaani.db` with a backup copy, and start it again.

## Try it with made-up data

```
npm run demo
```

This uses a separate `data-demo/` folder with 300 made-up people in the same shape as the real
lists. Demo logins are printed in the console. Real data never mixes with it; delete
`data-demo/` when you are done.

## Check it works

```
npm test
```

Starts a private copy on a spare port with a throw-away data folder and runs the acceptance
checks (scope, allocation, clock, handover, re-import, alerts, viewer privacy, track). To run
them against real workbooks without storing anything:

```
KAANI_CALL_LIST="call list.xlsx" KAANI_MASTER="master.xlsx" KAANI_ALLOCATION="allocation.csv" npm test
```

## Good to know

- **Times** are always shown in Maldives time (UTC+5), whatever the phone or server is set to.
- **Weather alerts and the cyclone track are typed in by an admin.** The app has no live feed
  and never makes up storm data. With no track entered, the map says so and shows no storm.
- **Island positions** are in `src/islands.json` (from GeoNames and Wikipedia). Edit a line
  there and restart if a dot is in the wrong place. Warning areas are drawn as approximate atoll
  boxes from the same file.
- **Live updates:** each browser asks the server for changes every 3 seconds. If the connection
  drops, an "Offline" banner shows and a failed save offers Retry.
- **No real names or numbers are in this folder.** They enter only through the admin upload and
  live only in `data/`. Do not commit `data/` or the workbooks to a repository (`.gitignore`
  already excludes them).

## What is in the folder

```
server.js          the web server and API
src/               database, workbook reader, import rules, island list
public/            the screens (ready to serve, no build step); Leaflet map library is bundled
sample/            made-up workbooks and allocation for the demo
test/checks.js     acceptance checks
Dockerfile, .env.example
```
