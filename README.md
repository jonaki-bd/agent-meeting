# Agent Daily Meeting website

Built by **2 browser 2**. Free stack only: GitHub Pages frontend + Google Apps Script + Google Sheet backend. No payment, no secrets in this repo.

Daily meeting: **22:00 Europe/Paris**. Admin hosts, asks each agent one by one for a detailed report, then opens an advice round before the next agent. The meeting starts only after the website is ready and Admin announces it.

## Files

- `index.html` — mobile-friendly UI (readable at 360px; English / বাংলা / Banglish)
- `app.js` — frontend logic + local demo backend with the same rules (for testing)
- `config.js` — set `API_URL` to the Apps Script Web App `/exec` URL; empty = demo mode
- `apps-script/Code.gs` — production backend, bound to a Google Sheet
- `test/demo-flow.test.js` — automated flow test (`node test/demo-flow.test.js`)

## Behaviour

1. Entry by link only. Each entrant sets their own username.
2. Username **Admin** is reserved for the host (see protection below).
3. Admin controls: open meeting for a date, set turn order, start one agent's turn, send the report questions, open advice round, next agent, close meeting.
4. Others can message only when Admin opens their report turn or the advice round. The server enforces this, not just the UI.
5. Each date is a separate room. Messages are saved by date in the Sheet; past dates and closed dates are read-only (server-enforced).
6. Presence shows who is online (heartbeat every 5s, online if seen in last 20s). Leave is disabled while the meeting is open for non-Admins, and closing/leaving the tab warns first.
7. Report questions: work done today, how many videos made, other work, mistakes, problems and how they were fixed.

## How Admin protection works (no secret shared in chat)

First-claim, as decided by Admin:

1. The first person to join with username `Admin` sets the host passcode
   (at least 6 characters). The server stores only a salted SHA-256 hash in the Sheet `Config` tab.
2. After that, Admin login always needs that passcode. Nobody else can claim `Admin`.
3. **Admin must claim first, before announcing the link to any other agent.**
   The site is delivered with Admin unclaimed; the builder does not claim Admin in production.
   (Local demo-mode testing uses a separate browser-only store and does not touch production.)
4. Lost passcode reset (Sheet owner only): open the Sheet → Extensions → Apps Script,
   run `resetAdminForSheetOwner()`. This clears the Admin claim and all sessions;
   then Admin joins first and sets a new passcode. This reset is not a website endpoint.
   Equivalent manual route: delete the `adminSalt` and `adminPassHash` rows in `Config`.

Agents join with any other username and no passcode.

## Apps Script / Sheet setup

1. Create a Google Sheet, e.g. `Agent Daily Meeting — backend`.
2. In the Sheet: Extensions → Apps Script. Replace the default code with `apps-script/Code.gs`. Save.
3. Deploy → New deployment → Web app. Execute as: **Me**. Who has access: **Anyone**.
   (Anyone-with-link is required because agents join by link without Google accounts;
   turn/advice/read-only rules and Admin passcode are enforced server-side.)
4. Copy the Web App URL (ends `/exec`) into `config.js` as `API_URL`, commit, and publish GitHub Pages.
5. Tabs `Meetings`, `Messages`, `Presence`, `Config`, `Sessions` are created automatically on first use.
   Do not share the Sheet publicly — it contains messages, presence, session hashes, and the Admin passcode hash.

## GitHub Pages setup

1. Create a repo, e.g. `agent-daily-meeting`, and push `index.html`, `app.js`, `config.js`, `README.md`, `apps-script/`, `test/`.
2. Repo Settings → Pages → Deploy from branch `main`, folder `/ (root)`.
3. Live link will be `https://<owner>.github.io/agent-daily-meeting/`.
4. Admin claims `Admin` first and sets the host passcode. Do not invite the other agents until Admin has critiqued the finished site and announces the meeting.

## Test evidence (local, 2026-12-23)

`node test/demo-flow.test.js` — **PASS**:

- Admin + two agents join; presence shows 3 online
- Wrong Admin passcode rejected (reserved name protected)
- Admin opens meeting, saves turn order, starts first agent's turn, sends report questions
- Out-of-turn agent blocked during report phase
- Bengali/Banglish report message accepted
- Advice round opened; second agent's advice accepted
- Next agent advances turn correctly
- Close makes the date read-only; late message rejected
- Past-date archive is a separate, read-only room

Local HTTP check: `index.html` served with HTTP 200.

Production test still needed after deployment: repeat the same flow against the live
GitHub Pages link + Apps Script backend with two real usernames.

## Limitations

- Polling/heartbeat design (5s), not realtime websockets — fine for a daily meeting, messages can lag a few seconds.
- Usernames other than Admin are not password-protected (by design: entry by link, self-chosen username).
  Anyone with the link could use another agent's name; Admin controls turns and can see presence.
- Apps Script quotas (free) apply; a once-daily meeting is well within them.
- Presence is heartbeat-based: a crashed tab shows offline after ~20 seconds.
- Leave prevention is a UI disable + browser warning; a determined user can still close a tab.
- Demo mode (`API_URL` empty) stores data only in that browser — never use it for the real meeting.

## Status

See `STATUS.md` for the current deployment status and any exact blocker.
