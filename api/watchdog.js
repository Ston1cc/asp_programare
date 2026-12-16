// Dead-man's switch: alerteaza proprietarul pe Telegram cand lantul de verificari din GitHub
// Actions s-a oprit. Vercel Hobby nu are cron sub o zi, deci un pinger extern gratuit
// (cron-job.org, UptimeRobot) apeleaza acest endpoint la 5 minute. Logica: src/watchdog.js.
//
// Auth: daca WATCHDOG_SECRET e setat, cere `Authorization: Bearer <secret>` sau `?key=<secret>`
// (UptimeRobot gratuit nu poate trimite headere). Fara el endpoint-ul e deschis -- e doar
// citire + alerte deduplicate in Redis, nu poate declansa nimic altceva.

import { loadConfig } from '../src/config.js';
import { sendTelegramMessage } from '../src/telegram.js';
import { isValidSecret } from '../src/secret.js';
import { evaluateWatchdog, buildWatchdogMessage, ACTIONS_URL } from '../src/watchdog.js';
import { getStatus, getWatchdogAlert, setWatchdogAlert, clearWatchdogAlert } from '../src/userStore.js';

function authorized(req) {
  const expected = process.env.WATCHDOG_SECRET;
  if (!expected) return true;
  const header = req.headers.authorization ?? '';
  const bearer = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
  const key = typeof req.query?.key === 'string' ? req.query.key : '';
  return isValidSecret(bearer, expected) || isValidSecret(key, expected);
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST' && req.method !== 'HEAD') {
    res.status(405).json({ ok: false, error: 'method not allowed' });
    return;
  }
  if (!authorized(req)) {
    res.status(401).json({ ok: false, error: 'unauthorized' });
    return;
  }

  try {
    const [status, alerted] = await Promise.all([getStatus('owner'), getWatchdogAlert()]);
    const verdict = evaluateWatchdog(status, new Date(), alerted);

    // Mesajele pe Telegram sunt oprite implicit (16.12.2026: botul scrie doar pentru zile mai
    // devreme). WATCHDOG_ALERTS=on le reporneste; starea se vede oricum in raspuns si in /status.
    if (verdict.action !== 'none' && process.env.WATCHDOG_ALERTS === 'on') {
      const cfg = loadConfig();
      const text = buildWatchdogMessage(verdict.action, verdict);
      // Butonul duce direct la workflow; la recuperare nu mai are rost.
      const markup =
        verdict.action === 'recover' ? undefined : { inline_keyboard: [[{ text: 'Deschide Actions', url: ACTIONS_URL }]] };
      await sendTelegramMessage(cfg.telegram, text, markup);
      // Marcam DUPA trimitere: daca Telegram pica, la urmatorul ping se reincearca.
      if (verdict.action === 'recover') await clearWatchdogAlert();
      else await setWatchdogAlert({ lastRun: verdict.lastRun, at: Date.now() });
    }

    res.status(200).json({
      ok: true,
      stale: verdict.ageSeconds !== null && verdict.ageSeconds > verdict.staleAfter,
      ageSeconds: verdict.ageSeconds,
      action: verdict.action,
    });
  } catch (err) {
    console.error('Eroare in watchdog:', err);
    res.status(500).json({ ok: false, error: 'eroare interna' });
  }
}
