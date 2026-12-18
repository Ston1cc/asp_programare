# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

No build step, linter, or test suite. Validation is done by running against the real ASP
API and a real Telegram bot.

```bash
cp .env.example .env             # fill in IDNP, doc series/issue date, Telegram bot token + chat id
node --env-file=.env src/index.js     # run the periodic checker once (npm run check)
```

Node ≥20.6 is required (`--env-file` and native `fetch` are used directly). The periodic
checker (`src/index.js`) is still zero-dependency — no `npm install` needed to run it.
`redis` is the project's one real dependency, added only for the webhook's
`src/userStore.js` (letting other people use the bot); `index.js` never imports it.

The webhook function (`api/telegram-webhook.js`) can't be run locally the same way — it's
a Vercel serverless function. Test it by curling the deployed URL directly (see README's
webhook section), or by unit-testing `src/live.js`'s `buildLiveReply` in isolation.

## Automatic messages (changed 16.12.2026, owner's request)

The **only** unsolicited message with exam info is the "earlier date opened" alert (owner and guests).
No daily 07:30 summary, no first-run message, no rate-limit / backup-switch / read-failure messages,
and watchdog messages are off unless `WATCHDOG_ALERTS=on`. This overrides older mentions below of a
heartbeat, summary or those notices (the builders in `format.js` remain, unused). Command replies,
access requests and the guest consent prompt are unaffected. Date window: with both `lastExam` and
`before` set, alerts cover `[lastExam, before]` inclusive with no retake gap; `MIN_GAP_DAYS` applies
only when `before` is unset.
Optional `from` („De la", added 18.12.2026) is an explicit lower bound: effective start = the later of
`from` and the `lastExam` start; `from > before` is refused on input.

## Architecture

Two independent pieces, both plain HTTP clients against ASP's public JSON API, sharing the
same `config`/`asp`/`format`/`telegram` modules, deployed to two different platforms
because they have fundamentally different latency requirements.

- **`src/index.js`** — periodic checker, run every **10 min** by
  `.github/workflows/check.yml` on GitHub Actions via a **self-chaining loop**
  (`scripts/ci-loop.sh`): one job loops `node src/index.js` + `POST /api/notify-guests` every
  `INTERVAL_SECONDS` (600, or the adaptive `nextIntervalSeconds`, see below) for `LOOP_MINUTES` (320), then its last step runs `gh workflow run
  check.yml` (`workflow_dispatch` from `GITHUB_TOKEN` is allowed; needs `actions: write`). GitHub's
  own `schedule` is *not* the cadence: it fired only 4–6×/day even at hourly (measured
  29.09–17.10.2026), so the `30 * * * *` cron is only the restart if the chain breaks. The
  `asp-check` concurrency group queues the successor behind the running job (GitHub keeps one
  pending run, so a stray `schedule` run never makes a second parallel loop); the "next job" step
  uses `(success() || failure())`, not `always()`, so a manual cancel really stops the chain. A new
  job reads `lastRun` from `state/slots.json` (committed by the previous job to the `state` branch) and waits
  out the rest of the interval before its first iteration — without this, every handoff (~4×/day)
  did a duplicate check, ~36 wasted ASP requests/day. Each iteration `git pull`s first, so a push
  takes effect on the next check; state is committed at most hourly (not per iteration) and at
  loop end. **Cadence (changed 30.11.2026): budget-driven.** `nextIntervalSeconds` = `budgetInterval` (`stats.js`) = `86400 × activeCategories ÷ budget` clamped to [3 min, 7200 s] (budget 160 per IDNP, ×2 with the backup identity): 1 category ≈ 9 min, 2 ≈ 18, 4 ≈ 36, 8 ≈ 72. Once the hourly adaptive schedule has ≥20 openings it takes over (same budget, spread by hour); `INTERVAL_SECONDS` only applies with `ADAPTIVE_CADENCE=off`. If the day's budget is used up the loop waits until 00:00 UTC (capped at 7200 s). **Earlier history (65 → 30 → 10 min, 21.11.2026):** 10 min = 144 runs/day × (number of *active* categories from `/setari`); with all 8 that is 1152 requests/day, far above the observed quota, so it only fits with few active categories (2 → 288/day, needs the backup identity; 1 → 144/day fits one IDNP). If more categories are re-enabled the quota runs out early in the day (circuit breaker below stops requests until 00:00 UTC; the backup identity, if configured, takes over). It was 65 min because: the daily ASP quota is per IDNP and on 18.10.2026 it started
  rejecting at the 182nd request (181 accepted) with checks every 15 min (768/day); at 65 min that
  is 22 runs × 8 = 176/day, leaving a small margin for the owner's `/acum` (8 requests each, same
  IDNP, *not* counted in `aspDaily`). Real quota is therefore somewhere ≥181, likely ~200. Fetches all monitored targets, diffs against `state/slots.json`
  (committed back to the `state` branch, since the runner is ephemeral), and sends a
  Telegram alert only when something notification-worthy changed, plus one full summary
  per day (heartbeat, gated on local time ≥ 7:30 in Europe/Chisinau). The workflow's
  "Commit state" step runs with `if: always()` — the check step exits 1 when every
  category fails, and without `always()` the state (failure streak, rate-limit block)
  would never be saved, so the failure alert could never fire.
  **ASP rate limit (verified live 24.09.2026): a daily quota per IDNP, not per IP, reset
  at 00:00 UTC** — same IP with a different IDNP answers normally; the blocked IDNP gets
  HTTP 429 with `Retry-After` up to 23:59:59 UTC. Roughly 250–300 `dates` requests/day
  (estimate — `state.aspDaily`, logged on every "OK —" line, exists to replace the guess
  with data). `asp.js` therefore throws `RateLimitError` on 429 instead of retrying (a
  retry only burns quota that's already gone); `index.js` treats it as a circuit breaker:
  stop the category loop at the first 429, persist `state.rateLimitedUntil`, notify once
  (`buildRateLimitMessage`), and make **zero** ASP requests until that time. A limited run
  exits 0 and leaves `consecutiveFailures` untouched — a 429 says nothing about the site's
  structure, unlike the "all categories failed" case the streak/alert exists for.
  **Backup identity (optional, owner's own):** `ASP_IDNP_2` / `ASP_DOC_SERIES_2` /
  `ASP_DOC_ISSUE_DATE_2` (all three or none, `loadConfig` → `config.backupPerson`). `runOwner`
  passes `checkPerson` a failover `fetchDates`: tries the primary, on 429 marks it blocked
  (`state.rateLimitedUntil`) and retries that same category on the backup
  (`state.backupRateLimitedUntil`, own quota; `aspDailyBackup` counts its requests). One
  `buildBackupSwitchMessage` when the primary first gets limited; `buildRateLimitMessage` +
  zero requests only when *every* identity is blocked. Vercel `/acum` and guests don't use the backup.
- **`/setari`, `/status`, `/sterge` confirmation (`src/prefs.js`, `src/status.js`,
  `api/owner-prefs.js`)** —
  `/setari` (owner + approved guests): inline toggles for teoretic/practic,
  obișnuit/urgent, each practic filiala, plus "📅 Până la" (a date target; the next text
  message is read as `pending: { step: 'prefBefore' }`, handled *separately* from the
  registration steps even though it shares the `pending:<chatId>` key, and a `/command`
  typed instead of an answer cancels it and runs normally). Prefs are stored plain in
  `prefs:<chatId>` (booleans + a date, no personal data). **Category toggles decide what is *fetched*
  (changed 21.11.2026):** `checkPerson` reads only `selectCategories(prefs)` (fewer `dates`
  requests = less ASP quota) and, since a disabled category is no longer read,
  `forgetCategories` (`state.js`) drops its `earliest`/`slots`/`initialized` from the state, so
  re-enabling it starts a silent baseline instead of a false "record" against stale data. A
  category that was *selected* but failed/429'd this run is not forgotten (`computeDiff` keeps
  it). The date window (`before`/`lastExam`) is still display-only: the diff covers every
  selected category and `applyPrefsToEvents`/`filterCategoryResultsByPrefs` trim what gets
  sent. `/acum` likewise reads only `selectCategories(prefs)`. The filiala filter
  applies to practic only (teoretic's single filiala, Salcâmilor, shares a `locationId`
  with one of practic's three and must not vanish when it's unchecked under practic).
  `pref:<path>` and `del:yes|no` callbacks are deliberately **not** owner-gated like
  `approve:`/`deny:`: their payload never carries a target chat id, so the action always
  applies to `cq.from.id` (the identity Telegram confirms) — nobody can touch another
  chat's settings or data by pressing a button. **The owner's prefs reach CI through
  `api/owner-prefs.js`** (`GET`, Bearer `NOTIFY_SECRET`): Redis is only reachable from
  Vercel, so `src/index.js` fetches them at the start of a run (5s timeout) and any failure
  falls back to `DEFAULT_PREFS` (show everything — a redundant alert beats a lost one).
  `/status` (owner only; `/status` is no longer an alias of `/acum`) is built by the pure
  `buildStatusMessage` from `status:owner` (the owner's `state/slots.json` fields, which CI
  POSTs as the body of its `/api/notify-guests` call, so a failed check still reports its
  stale `lastRun` — warned about after 35 min, three missed 10-min runs), `status:guests` (last guest-run summary) and
  live Redis counts. `/sterge` now only asks (`DELETE_CONFIRM_KEYBOARD`); the deletion runs
  in `handleDeleteCallback` after "Da, șterge", because it's a persistent keyboard button
  and one stray tap used to erase a guest's data.
- **Guest notifications (`src/check.js`, `src/guests.js`, `api/notify-guests.js`)** —
  approved + registered guests get the same automatic messages as the owner (alert on an
  earlier/new date + 07:30 summary), on *their own* IDNP and ASP quota. `src/check.js`
  `checkPerson` is the shared per-person core (fetch the categories selected in prefs, stop at the first
  `RateLimitError`, `computeDiff`, alert + heartbeat); it sends/writes nothing, the caller
  does. `src/index.js` uses it for the owner (file state); `src/guests.js` `runGuests`
  iterates `listApprovedAccess()` and for each guest skips if notifications are off
  (`notify:<chatId>` = `off`), no `person` yet, or `getAspBlock(idnp)` is active; otherwise
  runs `checkPerson` against `checker:guest:<chatId>` (plain Redis, no personal data, same
  shape as `state/slots.json`), sends with `REGISTERED_KEYBOARD`, then saves state **after**
  sending (a transient Telegram failure keeps the old state, so the alert retries instead
  of being lost). Per-guest try/catch: one guest who blocked the bot (Telegram 403) never
  stops the others. **It runs on Vercel, not in CI, on purpose:** guest data is encrypted
  with `USER_DATA_KEY`, and `REDIS_URL`/`USER_DATA_KEY` are write-only in Vercel (can't be
  read back to copy into GitHub) — so `check.yml`, after the owner's run (`if: always()`,
  `continue-on-error`), does `POST /api/notify-guests` with `Authorization: Bearer
  NOTIFY_SECRET` (a fresh secret set in both Vercel and GitHub; constant-time compare via
  `src/secret.js`). The key never leaves Vercel and `index.js` stays zero-dependency. A
  Redis lock (`checker:guests:lock`, 150s TTL) stops two overlapping runs from double-sending.
  **Guests are throttled per their own budget** (changed 30.11.2026; was a fixed 65 min): `guestIntervalMs(prefs)` = `budgetInterval` over `selectCategories(prefs)` with `BUDGET_PER_IDNP`, checked by `guestDueForCheck(state, now, intervalMs)` in `guests.js` (1 min jitter
  tolerance, from the guest state's `lastRun`; prefs are loaded before the due check): each guest has their own ~181–200
  requests/day quota. A guest is only reached when the CI loop ticks (owner's cadence), so a 1-category guest can't be
  checked faster than the owner's interval.
  **The opt-out must stay visible:** every automatic guest message ends with "Nu mai vrei
  notificări automate? Apasă /notificari" (`OPT_OUT_FOOTER`; the very first message uses
  `FIRST_RUN_FOOTER`, which explains what they'll receive), the registration-complete
  message says it, and `/notificari` (toggle, handled before the pending-registration check
  like `/help`) replies with how to flip it back. `/sterge` and `/revoca` also delete the
  guest's `checker:guest` and `notify` keys. `computeDiff` keeps the slots of categories it
  did *not* read this run (isolated failure or a mid-run 429); before, they were dropped and
  every date re-alerted as "new" on the next successful read — multiplied by guests.
- **`api/telegram-webhook.js`** — on-demand command responder, deployed as a Vercel
  serverless function and registered with Telegram via `setWebhook`. When the configured
  chat sends a recognized command (`/acum`, `/live`, `/check`, `/help`, `/setari`, plus
  owner-only `/status`, and
  `/inregistrare`/`/start`/`/sterge` for non-owner chats — see below), Telegram POSTs
  the update directly here — no polling, no state, response in ~1-2s. `/help` is checked
  **before** the pending-registration check in the non-owner branch — it's the escape
  hatch out of confusion, so it has to work even mid-registration, not get swallowed by
  step validation. Verifies the
  `X-Telegram-Bot-Api-Secret-Token` header against `TELEGRAM_WEBHOOK_SECRET` (constant-time
  compare via `crypto.timingSafeEqual`, not `!==`) before doing anything (the endpoint is
  public by nature; this is the only thing stopping a stranger who finds the URL from
  triggering a live fetch). Deployed as a separate Vercel project
  (`asp-programare-webhook`) with its own copy of the same env vars — **auto-deploys from
  git** (verified 30.11.2026: every push to `master` builds a production deployment
  within seconds; no manual redeploy needed).
  (An earlier version polled Telegram's `getUpdates` every 5 min via a second GitHub
  Actions workflow — replaced because polling has a hard ~5 min floor and no reasonable
  way to go lower on that platform. The webhook has none of that latency.)
  **Post-audit hardening (added after a security review found the bot let anyone
  register their own government ID with zero gatekeeping):** any chat that isn't the
  owner and isn't already `approved` in `access:<chatId>` (Redis, see `userStore.js`)
  gets a "cerere trimisă" reply instead of being asked for IDNP straight away; the owner
  is notified once (first message only, via `SET NX` in `requestAccessIfNew`) with an
  inline ✅ Aprobă / ❌ Respinge keyboard. Decisions arrive as `callback_query` updates
  (handled in `handleCallbackQuery`, separate from `message` updates in the same
  handler) — trusted only when `callback_query.from.id` matches the owner's configured
  chat ID, never the `callback_data` payload alone. `/utilizatori` (list approved chats)
  and `/revoca <chat_id>` (wipe access + person + pending state for one chat) are
  owner-only commands for managing this. The bot also `leaveChat`s itself out of any
  non-private chat immediately — it's designed for 1:1 use only, since a group would let
  anyone in it read whatever another member typed (including IDNP/serie/date during
  registration) and drive `/acum`/`/sterge` on someone else's saved data.
- **Owner `/acum` has no cooldown** (removed 21.11.2026 at the owner's request; `runOwnerLiveCheck` is now a
  plain call). Each one still costs 8 ASP requests from the owner's IDNP quota. Guests keep the per-chat
  Redis rate limit + global per-minute cap.
- **Paywall + consent (`src/payment.js`, `src/consent.js`, added 27.11.2026):** access is a one-time
  manual payment (50 MDL, `PAYMENT_PRICE_MDL`). **Active only when `PAYMENT_INSTRUCTIONS` is set** — without it
  the legacy approval flow is unchanged (photos from strangers are ignored too). Flow: new chat → access status
  `unpaid` + payment instructions, owner **not** notified → user sends a photo/document of the receipt (or
  `/platit`) → `pending`, the webhook `copyMessage`s the proof to the owner with the existing Aprobă/Respinge
  buttons (`handleUnpaidGuest`) → `approved` (no TTL under the paywall: one-time payment; `person:` still expires
  after 90 days and re-registering is free). `denied` users can resubmit. Non-approved users get nothing, including
  no `/acum`. **Consent gate:** an approved chat must have `consent:<chatId>` = `{version, at}` matching
  `CONSENT_VERSION` before the webhook processes anything (registration, `/acum`, `/setari`...); the notice
  (`buildPrivacyText`) states what is stored, that data goes to ASP, 90-day retention, and that the administrator
  can technically read it (holds `USER_DATA_KEY`) — keep it true to the code. `/confidentialitate` shows it to anyone.
  `/sterge` and `/revoca` delete the consent (= withdrawal). **Bump `CONSENT_VERSION` on any material change of the
  text**: `src/guests.js` then skips guests without valid consent (zero ASP requests) and sends the consent prompt
  once per 3 days (`markConsentPrompted`). The notice text is not legally reviewed. Photos/documents are only
  routed to `handleGuestMessage` under the paywall and are ignored for approved chats (otherwise a photo during
  registration would be validated as a wrong IDNP).
- **Watchdog (`api/watchdog.js`, `src/watchdog.js`, added 05.12.2026):** dead-man's switch for the CI chain. Every loop
  iteration already POSTs the state to `api/notify-guests.js`, which stores it as Redis `status:owner`; the watchdog compares
  `lastRun` with `max(2 × nextIntervalSeconds, 30 min) + 10 min` and sends one Telegram alert per outage (reminder every 6 h,
  a ✅ message on recovery; dedupe in Redis `watchdog:alerted`). Vercel Hobby has no sub-daily cron, so a free external pinger
  (cron-job.org / UptimeRobot, every 5 min) must call `GET /api/watchdog`; optional `WATCHDOG_SECRET` (Bearer or `?key=`).
  It only alerts: restarting the chain would need a GitHub PAT in Vercel. Pure logic is covered by `npm test`.
- **`src/live.js`** — the actual "fetch everything live + build the reply" logic, shared
  between the webhook and (if ever needed) a local script. Deliberately has no dependency
  on `state.js` — a live check bypasses the diff/history entirely by design. Unlike
  `index.js` (sequential, no time pressure), this fetches all `CATEGORIES` **in
  parallel** with a shorter retry/timeout budget (`FAST_FETCH_OPTIONS`) and a per-call
  memoization `Map` passed into `fetchCategoryDates` — required to fit inside Vercel's
  `maxDuration: 30` on `api/telegram-webhook.js` (8 categories run sequentially with the
  cron's slower retry policy would blow past that). A `RateLimitError` from any category
  (ASP's per-IDNP daily quota, see `src/index.js` above) is returned as
  `rateLimitedUntil`, and if nothing at all could be read the reply is the dedicated
  `buildAspBlockedMessage` ("try again after HH:MM") instead of a vague "8/8 unreadable".
  The webhook's `liveReplyText` persists that via `userStore.setAspBlock` and checks
  `getAspBlock` *before* fetching, so later `/acum`s for the same IDNP cost zero ASP
  requests until the quota resets (Redis is best-effort there — if it's down, the live
  check still runs, just without the memory of the block).
- **`src/asp.js`** — the only module that talks to `eservicii.gov.md/asp/dimtcca/api`.
  No browser/Playwright is used; it's a 3-step JSON chain per target: `get-service`
  (resolve a service ID from exam type + urgency [+ vehicle category for practic]) →
  `qmatic/locations` (resolve a location ID from its display name) → `qmatic/dates`
  (POST, returns available days ± ~3 months, with slot counts). Includes retry with
  backoff (`fetchWithRetry` takes an optional `{ retryDelays, timeoutMs }` — omitted for
  `index.js`, so the cron path's behavior is unchanged; `live.js` overrides both to stay
  fast) and a per-request `AbortSignal.timeout` on every attempt (a hung fetch used to be
  able to block a request indefinitely). `getServiceId`/`getLocations` take an optional
  `cache` `Map` that memoizes the in-flight *promise* (not just the resolved value) keyed
  by service path / service ID — only 4 distinct service paths exist across the 8
  monitored categories, so without it `live.js`'s parallel fetch would redundantly
  request the same service ID / location list multiple times. HTTP 429 is **not**
  retried: `fetchWithRetry` throws `RateLimitError` (with `until`, parsed from
  `Retry-After`; fallback next 00:00 UTC) immediately — see the rate-limit note under
  `src/index.js`. Strict response-shape validation throughout — an unexpected/malformed
  response is treated as a failure, never silently as "no slots available".
- **`src/config.js`** — defines `CATEGORIES`, the flattened list of (exam type ×
  urgency × location) targets actually monitored, built from `BASE_CATEGORIES` ×
  `LOCATIONS`. The theoretical exam has a single Chișinău location (Salcâmilor); the
  practical exam has three (Rădăuțanu, Ieșilor, Salcâmilor), each needing an explicit
  `servicePath` segment for the vehicle category — currently hardcoded to `BMechanical`
  (an automatic-transmission variant, `BAutomatic`, also exists and was verified live if
  that's ever needed instead). Also validates required env vars at startup.
  **Urgency is a separate exam-type name, not a boolean flag**: the real ASP site (captured
  22.09.2026 from the actual APO01 request flow's network calls) resolves urgent via
  `get-service/TheoreticalUrgentExam/False` / `PracticalUrgentExam/False/{categorie}` — a
  distinct `get-service` path, always with `False` as the second segment. An earlier version
  used `TheoreticalExam/True` / `PracticalExam/True/{categorie}` (urgency as `True` on the
  *same* exam type); that also returns 200 with a valid-looking service ID, but it's the
  wrong service — a silent failure that happened to mirror obișnuit's calendar. Confirmed
  live via the site's own "calendar informativ" widget (visible mid-flow before payment,
  network-tab-captured) that real urgent dates are genuinely earlier than obișnuit's.
- **Gearbox (`prefs.gearbox`, added 16.12.2026):** `/setari` picks `mecanica` (default) or `automata`, one at a
  time, practic only. `CATEGORIES` holds both variants (14 entries); automatic ones use `BAutomatic` and keys
  suffixed `-automat`, so switching forgets the other variant's state and starts a silent baseline. A run still
  reads at most 8 categories.
- **`src/state.js`** — persistence + diff logic, used only by the periodic checker (the
  webhook never touches this). Tracks, per category, the *earliest known available date*
  (not just a raw list of slots), and only fires a priority alert when that minimum gets
  earlier — that's the actual signal the monitor exists for. A category's first-ever read
  is a silent baseline (tracked via `state.initialized`) so day one doesn't fire a
  "record" alert for every category at once.
- **`src/format.js`** — all Telegram message construction, MarkdownV2 escaping, and
  date/timezone utilities (fixed to Europe/Chisinau regardless of runner locale). Always
  shows "obișnuit" and "urgent" as separate labeled lines — a deliberate user choice, not
  an oversight to "fix" by collapsing them. They usually do diverge in practice (urgent is
  often earlier — see the `config.js` note on the `servicePath` bug this used to mask).
  **`liveGroupLines`** (the `/acum` reply) renders every `obișnuit`/`urgent` line with the
  exact same shape — `eticheta: **dată** · peste N zile · X locuri` (or "fără zile
  libere") — regardless of whether the two dates coincide, diverge, or one of them has no
  free days at all; location (practic only) is always its own bold header line above,
  never inlined into a date line. An earlier version collapsed the two variants onto one
  shared line when their dates matched, showed a bare date-only comparison line with no
  days-until/slots when they diverged, and silently dropped a variant entirely when it had
  zero free dates — three different shapes for what's conceptually the same information,
  flagged as inconsistent after the security audit and rewritten to always use the one
  shape. Renders the multi-location practic comparison as a fixed-width table inside a
  ` ``` ` code block (in the heartbeat/summary message, via the separate
  `buildClosestDatesLines`/`closestLinesForGroup` path — unaffected by the `/acum`
  rewrite above), since Telegram does not render Markdown tables — only monospaced code
  blocks preserve column alignment.
- **`src/telegram.js`** — minimal Telegram Bot API client built on one generic
  `callTelegram(botToken, method, payload)` helper (POSTs to
  `api.telegram.org/bot<token>/<method>`, throws on a non-2xx or `{ok: false}`).
  `sendMessage`/`getUpdates`/`setMyCommands` are built on it, plus
  `answerCallbackQuery` (must be called on every inline-button press or Telegram shows a
  stuck "loading" spinner on the button), `editMessageText` (marks the access-request
  message as decided, in place), `deleteMessage` (removes a user's message containing
  IDNP/serie/date right after the bot reads it) and `leaveChat` (see the group-chat note
  under `api/telegram-webhook.js`). `getUpdates` is unused now that the responder is
  webhook-based, kept in case a polling fallback is ever needed again. Also exports three
  persistent reply-keyboards (`ACUM_KEYBOARD`, `REGISTERED_KEYBOARD`, `REGISTER_KEYBOARD`),
  each showing only the commands that actually apply to that chat's state, plus `/help`
  on all three — `sendTelegramMessage` defaults to `ACUM_KEYBOARD` so `index.js`'s calls
  (owner only) need no changes; the webhook passes the other two, or an inline
  approve/deny keyboard, explicitly depending on chat state. `sendTelegramMessage`
  returns the last sent message (needed to capture the access-request notification's
  `message_id`, later passed to `editMessageText` once the owner decides).
- **Statistics + adaptive cadence (`src/stats.js`, added 21.11.2026):** every owner run records *when new
  days open* into `state.stats` (committed with `state/slots.json`, so it survives across CI jobs): per exam
  type, `hour[24]` (Europe/Chisinau) and `dow[7]` counters, `openings` (runs in which ≥1 new day appeared for
  that type) and `days` (new days). `checkPerson` now also returns the raw `events` (`earlierDays`,
  `newLaterDays` before prefs filtering) for this; the silent baseline of a first/re-enabled category
  produces no events. Once ≥ `MIN_SAMPLES` (20) openings are known, `computeSchedule` turns the hourly
  histogram into a per-hour check interval: runs/day = budget / categories-per-run, split across hours
  proportionally to (smoothed) openings, clamped to [3 min, 30 min] with the surplus redistributed, and a
  hard cap of 7200 s (`HARD_MAX_INTERVAL_SECONDS` — `scripts/ci-loop.sh` ignores larger values and would fall
  back to the *faster* fixed interval). Budget = `ASP_DAILY_BUDGET` or `BUDGET_PER_IDNP` (160, under the
  observed ~181–200 quota) × configured identities. `src/index.js` stores `state.nextIntervalSeconds` (and
  `state.schedule` for `/statistici`); `ci-loop.sh` reads it after each run instead of the fixed
  `INTERVAL_SECONDS` (also for the first wait of a new job). With too little data it uses `budgetInterval` (see Cadence above) instead of a fixed
  interval; `ADAPTIVE_CADENCE=off` or an invalid value falls back to `INTERVAL_SECONDS`; once the day's quota budget is
  used up it slows to 30 min until 00:00 UTC. If the budget can't afford even one run per 30 min (e.g. all 8
  categories on one IDNP) the cold-hour intervals exceed 30 min — that is the budget talking. Detection
  hour is only as precise as the cadence, and a day that vanishes and reappears counts as an opening, so
  the histogram is approximate by nature. The owner reads it with `/statistici` (`buildStatsMessage` over
  `status:owner`, which `api/notify-guests.js` fills from the CI POST via `sanitizeStats` /
  `sanitizeSchedule`); `/status` shows the current cadence and its stale-run warning threshold follows the
  interval (`2.5 ×`, min 35 min). Guests are unaffected: they keep their own ≥65 min throttle.
- **Booking button:** every automatic *data* message (alert + summary, owner in `src/index.js`, guests in
  `src/guests.js`) carries `BOOKING_KEYBOARD` (`telegram.js`), an inline URL button to `ASP_BOOKING_URL`
  (`config.js`, the Blazor booking app at `eservicii.gov.md/asp/dimtcca`; no per-exam deep link, the app is
  a WASM SPA). Rate-limit / failure / backup-switch messages don't get it. An inline `reply_markup` doesn't
  remove the persistent reply keyboard already in the chat.
- **`src/registration.js`** + **`src/userStore.js`** — let people other than the bot's
  owner use it too, *in their own name* (own IDNP/doc series/issue date), not the
  owner's, but **only once the owner has approved that chat** (see
  `api/telegram-webhook.js` above) — an unrestricted version of this flow is exactly what
  a security audit flagged: anyone finding the bot could register a government ID with no
  gatekeeping at all. Only the webhook touches these — `index.js` (periodic checker)
  still only ever runs as the owner, from `.env`, unchanged. `registration.js` is the
  pure state machine: IDNP (validated as 13 digits *and* checked against Moldova's real
  checksum — weights 7/3/1 repeated over the first 12 digits, mod 10 must equal digit
  13 — to catch typos before they ever reach ASP) → seria → data eliberării, each
  validated and re-prompted on bad input. Any step's raw input starting with `/` is
  treated as "user typed a command instead of answering" and cancels registration with a
  clear message (`{ cancelled: true }`) instead of being validated as a nonsense IDNP —
  the pre-audit version would confusingly reject `/acum` typed mid-registration as
  "IDNP invalid". Also exports `buildHelpMessage` (adapts its command list to owner /
  already-registered / needs-to-register / needs-approval) and the access-request
  message builders (`formatAccessRequestText`, `buildAccessDecisionLine`,
  `buildAccessDecisionMessage`, plus the `ACCESS_*` reply constants) used by the
  approval flow. `userStore.js` persists everything in Redis (via the `redis` npm
  client — the one dependency the project has, used only by the webhook; `index.js`'s
  zero-dependency checker never imports this module), with the connection configured
  with a 5s connect timeout and a bounded reconnect strategy (gives up after 3 tries
  instead of hanging a request indefinitely), and resets its cached connection promise
  on a failed `connect()` so the next request can retry instead of being stuck replaying
  the same rejected promise until the instance recycles. Three record types, all with
  TTLs so stray personal data doesn't accumulate forever: `person:<chatId>` (90 days),
  `pending:<chatId>` (10 minutes — an abandoned mid-registration chat doesn't stay
  wedged), `access:<chatId>` (30 days while pending/denied, 90 while approved).
  **Every value written through `setJSON`/`getJSON` is encrypted AES-256-GCM** with
  `USER_DATA_KEY` (32 random bytes, base64, kept separate from `REDIS_URL`) before it
  touches Redis — this stores real government ID numbers belonging to people who are not
  the project's owner, so a leaked/misconfigured Redis connection string alone must not
  be enough to read them. A record that fails to decrypt (wrong key, corruption, or the
  pre-encryption plaintext format from before this was added) is treated as if it didn't
  exist, not as a fatal error. The ASP daily-quota block (`getAspBlock`/`setAspBlock`) is
  keyed `asp:blocked:<sha256(idnp)>` — hashed because Redis keys aren't encrypted and an
  IDNP is personal data — with a TTL equal to the time left until the block ends, so it
  expires on its own. Per IDNP, so the owner and each guest are independent.
  Rate-limiting (`tryAcquireRateLimit`,
  `isGlobalRateLimited`) lives here too, as plain Redis counters (no personal data, so no
  encryption) — per-chat so one user's `/acum` doesn't put another user on cooldown (the
  original single shared in-memory cooldown did exactly that), plus a global per-minute
  cap to protect ASP's API from combined volume across every registered user. `/sterge`
  lets anyone erase their own stored data on demand.
- **`scripts/set-commands.mjs`** — one-off script (`npm run set-commands`) that registers
  the command list in Telegram's native "Menu" button next to the text field, with a
  reduced list scoped just to the owner's chat (no `/inregistrare`/`/sterge` — meaningless
  for someone whose data comes from `.env`, not Redis — but with `/utilizatori` and
  `/revoca`, meaningless for anyone else). Re-run only when the command list changes,
  not on every deploy.

### Why MarkdownV2 escaping is centralized and non-negotiable

`escapeMarkdownV2` must be applied to every piece of dynamic text (dates, error messages,
location names — several contain `.` and `(` `)`), but never to the literal `*`/`_`/code
fence markup characters that provide bold/italic/monospace. The pattern used throughout
`format.js` is: escape each text fragment individually, then wrap the *already-escaped*
result in markup characters — never escape a string that already contains markup, or the
markup itself gets escaped into literal text and Telegram either renders it wrong or
rejects the message outright with a 400.

### Alert classification (see comments in `state.js`)

A new date is one of three things, each handled differently:
1. It makes the category's earliest date *earlier* → priority alert (🔥), the main signal.
2. It's new but later than the current earliest → **no alert any more** (changed
   17.10.2026: only "earlier than before" matters, and at a 15-min cadence the extra
   messages were noise). `computeDiff` still returns `newLaterDays` and still tracks them
   in `slots`; `checkPerson` always passes `newLaterDays: []` to `buildAlertMessage`
   (changed 01.12.2026: the old "Ultimul examen ⇒ alert every new day" exception is gone, it spammed
   days weeks ahead). With a date window (`prefs.lastExam` / `prefs.before`), `computeDiff` gets an `inWindow`
   predicate and measures the record *inside the window*: alert = a day earlier than the earliest known
   in-window day (from the previous `slots`), not earlier than a hidden out-of-window minimum.
   A slot that disappears and reappears counts as new again. `lastExam` + `MIN_GAP_DAYS` (`prefs.js`:
   teoretic 5 days, practic 10 — retake gap after an exam) gives a per-type earliest bookable date
   (`minDateFor`); anything earlier is hidden from alerts, `/acum` and the summary. Both are
   display-only like all prefs. The date prompts share `pending:<chatId>` steps `prefBefore` /
   `prefLastExam`, handled by `handlePrefDate` in the webhook.
3. A previously-seen date disappears → no alert, only reflected in the next heartbeat.
4. **Calendar horizon (30.11.2026):** a day later than the latest day ever seen for that category
   (`state.horizon[key]`, sticky: only grows, survives that day being booked) is never alerted — not even with a date
   window set. ASP extending its calendar, or the month rollover in `filterCurrentAndNextMonth`, is not a freed slot.
   `computeDiff` returns these as `horizonDays` (log only) and keeps them in `slots`/`earliest`, so the summary and
   `/acum` still show them; they are excluded from `events`, hence also from the stats/adaptive schedule. An old
   state without `horizon` derives it from the saved `slots` (no burst after deploy); a category that never had any day
   (`prevHorizon === null`) still alerts on its first. `forgetCategories` drops the horizon with the rest.

This is intentional, not an oversight — this project is about surfacing "you can book
sooner than before", not raw diffing of every open/close event.
