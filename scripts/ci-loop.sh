#!/usr/bin/env bash
# Bucla de verificare din CI: un singur job ruleaza `node src/index.js` + notificarile
# invitatilor la fiecare INTERVAL_SECONDS (implicit 600 = 10 min) timp de LOOP_MINUTES, apoi
# iese (pasul urmator din workflow porneste succesorul). De ce nu `schedule`: GitHub il executa
# doar de 4-6 ori pe zi chiar si setat mai des (masurat 29.09-17.10.2026).
#
# De ce era 65 min (acum 10, la cererea proprietarului): ASP limiteaza cererile pe IDNP, zilnic. 18.10.2026 limita a inceput sa respinga la
# a 182-a cerere a zilei (181 acceptate), cu verificari la 15 min (768 cereri/zi). La 65 min erau
# 22 rulari x 8 = 176 cereri/zi.
#
# Cadenta: dupa fiecare rulare, src/index.js scrie `nextIntervalSeconds` in state/slots.json --
# calculat din bugetul zilnic de cereri ASP impartit la categoriile active din /setari (1 categorie =
# cat de des permite cota, mai multe = mai rar), iar dupa destule date mai des in orele in care apar
# de obicei locuri (vezi src/stats.js). INTERVAL_SECONDS ramane doar pentru ADAPTIVE_CADENCE=off
# sau cand state-ul nu are nicio valoare.
#
# Variabile: LOOP_MINUTES (cat tine bucla), INTERVAL_SECONDS, NOTIFY_SECRET, plus cele ale lui
# src/index.js (ASP_*, TELEGRAM_*). Intoarce codul ultimei verificari, ca run-ul sa apara rosu
# daca ultima iteratie a esuat (toate categoriile au picat).

set -u

LOOP_SECONDS=$(( ${LOOP_MINUTES:-320} * 60 ))
INTERVAL=${INTERVAL_SECONDS:-600}
COMMIT_EVERY=3600
NOTIFY_URL="https://asp-programare-webhook.vercel.app/api/notify-guests"

START=$SECONDS
LAST_COMMIT=$SECONDS
LAST_RC=0

git config user.name "asp-programare-bot"
git config user.email "actions@users.noreply.github.com"

# State-ul traieste pe branch-ul orfan `state` (fisierul `slots.json` la radacina), NU pe master:
# altfel ~24 commit-uri/zi umplu istoria lui master si declanseaza build-uri Vercel inutile.
# `state/slots.json` din working tree e ignorat de git pe master; aici il citim de pe `state` la
# start si il trimitem inapoi pe `state` printr-un worktree separat. Un singur scriitor ruleaza
# odata (grupul de concurenta `asp-check`), deci push-ul nu intra in conflict.
STATE_BRANCH=state
STATE_FILE=state/slots.json

# La start: ultima versiune comisa pe `state` (daca branch-ul nu exista inca, ramane ce e pe disc).
pull_state() {
  mkdir -p "$(dirname "$STATE_FILE")"
  if git fetch -q origin "$STATE_BRANCH" 2>/dev/null; then
    git show "origin/$STATE_BRANCH:slots.json" > "$STATE_FILE.tmp" 2>/dev/null       && mv "$STATE_FILE.tmp" "$STATE_FILE"       || { rm -f "$STATE_FILE.tmp"; echo "WARN: branch-ul $STATE_BRANCH nu are slots.json; continui cu state-ul local."; }
  fi
}

commit_state() {
  [ -f "$STATE_FILE" ] || return 0
  local wt="${RUNNER_TEMP:-/tmp}/state-wt"
  rm -rf "$wt"; git worktree prune

  if git fetch -q origin "$STATE_BRANCH" 2>/dev/null; then
    git worktree add -q --detach "$wt" "origin/$STATE_BRANCH" || { echo "WARN: worktree esuat; se reincearca la urmatoarea salvare."; return 0; }
  else
    # Prima salvare: creeaza branch-ul orfan.
    git worktree add -q --detach "$wt" || { echo "WARN: worktree esuat; se reincearca la urmatoarea salvare."; return 0; }
    git -C "$wt" checkout -q --orphan "$STATE_BRANCH" && git -C "$wt" rm -rfq . 2>/dev/null
  fi

  cp "$STATE_FILE" "$wt/slots.json"
  git -C "$wt" add slots.json
  if ! git -C "$wt" diff --staged --quiet; then
    git -C "$wt" commit -q -m "state: update"       && git -C "$wt" push -q origin "HEAD:refs/heads/$STATE_BRANCH"       || echo "WARN: nu am putut trimite commit-ul de state; se reincearca la urmatoarea salvare."
  fi
  git worktree remove --force "$wt" 2>/dev/null || true
}

notify_guests() {
  local body=state/slots.json
  if [ ! -f "$body" ]; then
    echo '{}' > "${RUNNER_TEMP:-/tmp}/empty.json"
    body="${RUNNER_TEMP:-/tmp}/empty.json"
  fi
  # Un esec aici nu opreste bucla: proprietarul si-a primit deja verificarea.
  curl -sS --fail-with-body --max-time 150 -X POST \
    -H "Authorization: Bearer ${NOTIFY_SECRET:-}" \
    -H "Content-Type: application/json" \
    --data-binary "@$body" \
    "$NOTIFY_URL" || echo "WARN: notify-guests a esuat."
  echo
}

# Secunde de asteptat inainte de prima iteratie: daca job-ul precedent a rulat acum mai putin de
# INTERVAL (predare intre doua joburi, sau un `schedule` care cade imediat dupa), nu facem o a doua
# verificare in aceeasi fereastra -- ar irosi 8 cereri din cota zilnica. `lastRun` din state/slots.json
# e fresh: job-ul precedent il comite la final, inainte ca acesta sa faca checkout.
# Intervalul scris de ultima rulare in state/slots.json (60..7200 s), sau nimic.
next_interval() {
  node -e "
    try {
      const s = JSON.parse(require('fs').readFileSync('state/slots.json', 'utf8'));
      const v = Number(s.nextIntervalSeconds);
      if (Number.isFinite(v) && v >= 60 && v <= 7200) console.log(Math.round(v));
    } catch {}
  "
}

initial_wait() {
  node -e "
    try {
      const s = JSON.parse(require('fs').readFileSync('state/slots.json', 'utf8'));
      const last = s.lastRun ? Date.parse(s.lastRun) : NaN;
      if (Number.isNaN(last)) process.exit(0);
      const v = Number(s.nextIntervalSeconds);
      const iv = Number.isFinite(v) && v >= 60 && v <= 7200 ? v : ${INTERVAL};
      const wait = Math.ceil((last + iv * 1000 - Date.now()) / 1000);
      console.log(Math.max(0, Math.min(wait, iv)));
    } catch { process.exit(0); }
  "
}

pull_state

WAIT0=$(initial_wait)
if [ -n "${WAIT0:-}" ] && [ "$WAIT0" -gt 0 ]; then
  echo "Ultima verificare e recenta -- astept ${WAIT0}s inainte de prima iteratie."
  sleep "$WAIT0"
fi

while true; do
  ITER_START=$(date +%s)
  echo "=== iteratie $(date -u +%H:%M:%SZ) ==="

  # Codul se reia din git la fiecare iteratie: un push nou intra in vigoare la urmatoarea
  # verificare, nu abia dupa ~5 ore, cand porneste urmatorul job.
  # Codul nou intra in vigoare doar daca trece testele; altfel ramanem pe ultimul commit bun.
  # `env -i`: testele nu primesc secretele jobului.
  GOOD=$(git rev-parse HEAD)
  git pull --rebase --autostash -q origin master || echo "WARN: pull esuat, continui cu codul curent."
  if [ "$(git rev-parse HEAD)" != "$GOOD" ] && ! env -i PATH="$PATH" node --test; then
    echo "::error::Testele pica pe codul nou; continui cu $GOOD."
    git reset -q --keep "$GOOD"
  fi

  node src/index.js
  LAST_RC=$?
  notify_guests

  # State-ul se comite cel mult o data pe ora (altfel un commit la fiecare iteratie). Un job
  # intrerupt pierde cel mult o ora de state, iar urmatorul reia de la ultimul commit.
  if (( SECONDS - LAST_COMMIT >= COMMIT_EVERY )); then
    commit_state
    LAST_COMMIT=$SECONDS
  fi

  # Urmatoarea iteratie la NEXT secunde dupa inceputul acesteia (adaptiv sau INTERVAL); daca nu mai
  # incape in fereastra, iesim.
  NEXT=$(next_interval)
  NEXT=${NEXT:-$INTERVAL}
  WAIT=$(( NEXT - ($(date +%s) - ITER_START) ))
  (( WAIT < 0 )) && WAIT=0
  if (( SECONDS - START + WAIT >= LOOP_SECONDS )); then
    break
  fi
  sleep "$WAIT"
done

commit_state
exit "$LAST_RC"
