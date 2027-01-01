# CLAUDE.md

Guidance for Claude Code in this repository. It describes **current** behaviour only. When a rule
changes, edit it in place instead of adding a newer note below the old one (history is in git).

Telegram bot that watches the ASP (Moldova) driving-exam calendar in Chișinău and alerts when an
earlier date opens.

## Commands

```bash
npm test                  # node --test; no network, no Redis server, no npm install needed
cp .env.example .env      # IDNP, doc series/issue date, Telegram bot token + chat id
npm run check             # one real check (node --env-file=.env src/index.js)
npm run set-commands      # Telegram menu; only when the command list changes
```

Node ≥20.6. No build step, no linter. The only dependency is `redis`, used by the Vercel side
through `src/userStore.js`; `src/index.js` must stay dependency-free. Tests swap `redis` for
`test/helpers/fake-redis.mjs` and replace `fetch` (`test/helpers/webhook-env.mjs`). The webhook can't
run locally; test it through `test/webhook.test.mjs`.

## Pushing to `master` goes live

Two things follow `master` on their own: Vercel (webhook project `asp-programare-webhook`) and the
running checker (`scripts/ci-loop.sh` pulls before every check). Both are gated on the tests:
`ignoreCommand` in `vercel.json` skips the deploy, and `ci-loop.sh` goes back to the last good
commit. A new job's first checkout is not gated. `.github/workflows/test.yml` only shows the red X.
Tests run with `env -i`, so never make them depend on real environment variables.

## What the bot may send by itself

The owner wants silence unless it matters. Unsolicited messages are limited to:

1. The "earlier date opened" alert (owner and guests).
2. Owner only: "I can't read the calendar" after 45 minutes with no category readable, once per outage,
   and "I can see it again" when an announced outage ends (`src/health.js`). ASP 429 neither starts nor ends that count.
3. Guests: the consent prompt when the privacy text changes (at most every 3 days).
4. Watchdog messages, only with `WATCHDOG_ALERTS=on`.

No daily summary, first-run, rate-limit or backup-switch messages. Unused builders for
them remain in `format.js`. Command replies and access requests are not affected.

## Where things run

- **Checker (owner):** `src/index.js`, looped by `scripts/ci-loop.sh` inside
  `.github/workflows/check.yml`. The job runs ~320 min, then dispatches its successor; GitHub's
  `schedule` fires only a few times a day and is just the restart if the chain breaks. State is
  `state/slots.json`, committed at most hourly to the orphan branch `state` (ignored on `master`).
  Exit code 1 means every category failed.
- **Guests:** `src/guests.js` via `POST /api/notify-guests`, called by the loop after each owner
  check. It runs on Vercel because `REDIS_URL` and `USER_DATA_KEY` live only there. Redis lock
  against double sends; state saved after sending; one guest's error never stops the others. No new
  ASP request after 80 s (`maxDuration` 120); the rest wait for the next run. If Telegram refuses a guest
  for good (403), the old diff is kept but `lastRun` moves, so they aren't re-read on every tick.
- **Commands:** `api/telegram-webhook.js` checks the secret header and routes to `src/webhook/`
  (`owner`, `guest`, `callbacks`, `settings`, `live-check`, `reply`). `maxDuration` 30 s, so
  `/acum` (`src/live.js`) fetches in parallel with shorter timeouts and an 18 s total deadline.
- **Owner settings in CI:** `api/owner-prefs.js` (Bearer `NOTIFY_SECRET`); on any failure the
  checker uses `DEFAULT_PREFS` (a spare alert beats a lost one).
- **Watchdog:** `api/watchdog.js` + `src/watchdog.js`, pinged by an external service; detects a
  stopped chain, can't restart it.

## ASP API (`src/asp.js`, `src/config.js`)

- 3 steps: `get-service` → `qmatic/locations` → `qmatic/dates` (POST). No browser.
- Urgency is a separate exam type (`TheoreticalUrgentExam`, `PracticalUrgentExam`), always with
  `/False`. `TheoreticalExam/True` also answers 200 but returns another service's calendar.
- Theory has one location (Salcâmilor), practice three (Rădăuțanu, Ieșilor, Salcâmilor).
  `CATEGORIES` has 14 entries (manual `BMechanical`, automatic `BAutomatic` with `-automat` keys);
  one gearbox at a time, so a run reads at most 8.
- Unexpected response shape is a failure, never "no slots". 4xx is not retried (it would cost quota).
- **Quota is per IDNP and per day** (reset 00:00 UTC, observed ~181–200 `dates` requests). HTTP 429
  is never retried: `RateLimitError` stops the run, and that IDNP gets zero requests until reset.
  Optional owner backup identity `ASP_IDNP_2` / `ASP_DOC_SERIES_2` / `ASP_DOC_ISSUE_DATE_2`
  (all or none) takes over per category. The checker's 429 reaches `/acum` through `notify-guests`.

## Cadence (`src/stats.js`)

Interval = 86400 × active categories ÷ budget (160 per IDNP, or `ASP_DAILY_BUDGET`), clamped to
3 min – 2 h. After 20 observed openings it becomes per-hour, following when dates open.
`ADAPTIVE_CADENCE=off` uses `INTERVAL_SECONDS`. `ci-loop.sh` ignores values above 7200 s. Guests are
throttled by their own budget and can't be checked more often than the loop ticks. `/acum` requests
are not counted in `aspDaily`, which counts only `dates` requests actually sent (retries included).

## Alert rules (`src/state.js`, `src/prefs.js`)

- Only a day **earlier** than the earliest known one alerts. Later new days don't.
- „Am programat” (`booked` callback) sets `prefs.paused`: no alerts, no automatic ASP requests,
  state forgotten (silent baseline on resume). `/acum` still works. A paused owner's loop keeps the
  one-category cadence so guests are still checked.
- Sent alerts are tracked in `state.alerts` (message id + announced days, no text). When an announced
  day disappears, `src/alerts.js` edits the old message to "Ocupat" (edits don't notify). Best
  effort: it never throws or blocks a check. Today or past days are dropped without an edit.
- First read of a category is a silent baseline. Disabled categories are not fetched and are
  forgotten, so re-enabling starts a new baseline. Categories that failed keep their state.
- A day beyond the latest ever seen (`horizon`) never alerts: that is the calendar growing.
- Date window is display-only. `before` / „De la" (`from`) bound it; `lastExam` alone adds the retake
  gap (theory 5 days, practice 10). With both `lastExam` and `before`, `[lastExam, before]` with no
  gap. Effective start is the later of `from` and the `lastExam` start. An empty window
  (`from` or `lastExam` after `before`, or `before` in the past) is refused; clearing always works.

## Access, privacy, safety

- Strangers only create an access request (owner notified once). Approval buttons trust
  `callback_query.from.id`, never the payload. `pref:`, `del:`, `consent:` carry no target id.
- Paywall only when `PAYMENT_INSTRUCTIONS` is set: `unpaid` → receipt → `pending` → owner decides.
- Nothing is processed without consent for the current `CONSENT_VERSION` (`src/consent.js`). Bump it
  on any material change of the text and keep the text true to the code. Not legally reviewed.
- Guest personal data is AES-256-GCM encrypted in Redis with TTLs; block keys are an
  HMAC of the IDNP. Registration answers are deleted from the chat, and so is anything that looks like an
  IDNP or series outside a registration step. Never log message text.
- The bot leaves non-private chats. `/sterge` asks before deleting; it also removes the name from
  the access record but keeps the access itself.

## Telegram messages

MarkdownV2: run `escapeMarkdownV2` on every dynamic fragment, then add markup around the escaped
text; never escape a string that already has markup. The fake Telegram in tests answers 400 to invalid
MarkdownV2, like the real one. Keep "obișnuit" and "urgent" as separate lines
with the same shape, even when dates match (deliberate). Guest automatic messages end with the
`/notificari` opt-out. Dates use Europe/Chisinau.

## Languages (`src/i18n.js`)

- User-facing text lives in `TEXTS` in Romanian, Russian and English, side by side and unescaped. Use
  `tm(lang, key)` (`format.js`) for MarkdownV2 messages, `t(lang, key)` for buttons and toasts. Tests
  fail if a language is missing or a key is unused. Owner-only messages (`/status`, `/statistici`,
  `/cereri`, health, watchdog) stay Romanian.
- The choice is `lang:<chatId>` in Redis: no TTL, allowed before approval, deleted by `/sterge`. A
  guest's first message saves the Telegram language (unknown means Romanian) and shows the picker once.
  The owner gets Romanian until they choose with `/limba`. CI reads the owner's from `api/owner-prefs.js`.
- The Telegram command menu follows the Telegram app language, not `/limba`.
