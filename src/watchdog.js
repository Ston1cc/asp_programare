// Dead-man's switch pentru lantul din GitHub Actions. Logica pura (fara I/O), apelata de
// api/watchdog.js; testata in test/watchdog.test.mjs.
//
// Semnalul: la fiecare iteratie, CI trimite state-ul la api/notify-guests.js, care il salveaza
// in Redis ca `status:owner` (cu `lastRun` = momentul ultimei verificari si
// `nextIntervalSeconds` = cat asteptam pana la urmatoarea). Daca `lastRun` e mult mai vechi
// decat intervalul asteptat, lantul s-a rupt (job anulat, runner picat, GitHub cazut) sau CI nu
// mai ajunge la Vercel -- in ambele cazuri proprietarul nu mai primeste verificari.

import { escapeMarkdownV2 } from './format.js';

const MIN_GRACE_SECONDS = 30 * 60; // sub 30 min nu alertam, oricat de des ar fi cadenta
const EXTRA_SECONDS = 10 * 60; // marja pentru predarea intre doua joburi (coada GitHub)
const REMIND_AFTER_MS = 6 * 60 * 60 * 1000; // cat timp ramane stricat, reamintim la 6 ore
const DEFAULT_INTERVAL_SECONDS = 600;

/** Dupa cate secunde fara `lastRun` nou consideram lantul oprit. */
export function staleAfterSeconds(nextIntervalSeconds) {
  const next =
    Number.isFinite(nextIntervalSeconds) && nextIntervalSeconds > 0 ? nextIntervalSeconds : DEFAULT_INTERVAL_SECONDS;
  return Math.max(2 * next, MIN_GRACE_SECONDS) + EXTRA_SECONDS;
}

/**
 * @param {{ lastRun?: string|null, nextIntervalSeconds?: number|null }|null} status  `status:owner` din Redis
 * @param {Date} now
 * @param {{ lastRun: string, at: number }|null} alerted  ultima alerta trimisa (Redis `watchdog:alerted`)
 * @returns {{ action: 'none'|'alert'|'remind'|'recover', ageSeconds: number|null, staleAfter: number|null, lastRun: string|null }}
 */
export function evaluateWatchdog(status, now, alerted) {
  const lastRun = typeof status?.lastRun === 'string' ? status.lastRun : null;
  const lastMs = lastRun ? Date.parse(lastRun) : NaN;
  // Fara date (prima rulare, Redis gol) nu avem ce compara -- nu alertam.
  if (Number.isNaN(lastMs)) return { action: 'none', ageSeconds: null, staleAfter: null, lastRun };

  const ageSeconds = Math.max(0, Math.round((now.getTime() - lastMs) / 1000));
  const staleAfter = staleAfterSeconds(status.nextIntervalSeconds);
  const base = { ageSeconds, staleAfter, lastRun };

  if (ageSeconds <= staleAfter) {
    return { ...base, action: alerted ? 'recover' : 'none' };
  }
  if (!alerted) return { ...base, action: 'alert' };
  if (now.getTime() - alerted.at >= REMIND_AFTER_MS) return { ...base, action: 'remind' };
  return { ...base, action: 'none' };
}

export function formatAge(seconds) {
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h}h ${rest}min` : `${h}h`;
}

export const ACTIONS_URL = 'https://github.com/Ston1cc/asp_programare/actions/workflows/check.yml';

/** MarkdownV2, ca orice mesaj trimis cu sendTelegramMessage (neescapat, Telegram raspunde 400). */
export function buildWatchdogMessage(kind, { ageSeconds, staleAfter }) {
  if (kind === 'recover') {
    return escapeMarkdownV2(`✅ Verificările ASP au reluat (ultima rulare acum ${formatAge(ageSeconds)}).`);
  }
  const head = kind === 'remind' ? '⚠️ Încă nicio verificare ASP' : '⚠️ Verificările ASP s-au oprit';
  return escapeMarkdownV2(
    `${head}: ultima rulare a fost acum ${formatAge(ageSeconds)} ` +
    `(se așteaptă una cel puțin la ${formatAge(staleAfter)}).\n\n` +
    `Lanțul din GitHub Actions s-a rupt probabil. Pornește-l: Actions → „Verifica locuri ASP” → Run workflow. ` +
    `Până atunci nu primești alerte pentru locuri noi.`,
  );
}
