// "Sunt stricat": un singur mesaj cand nicio categorie nu s-a mai putut citi de 3 ore. Fara el,
// o schimbare in API-ul ASP ar arata exact ca "nu sunt locuri libere". Logica pura (fara I/O),
// apelata de src/index.js, doar pentru proprietar.

import { escapeMarkdownV2 } from './format.js';

export const BROKEN_AFTER_MS = 3 * 60 * 60 * 1000;

const HEALTHY = { failingSince: null, brokenAlertSent: false };

/**
 * @param {object} state  state-ul dinaintea rularii (`failingSince`, `brokenAlertSent`)
 * @param {{ selected: number, read: number, allFailed: boolean }} run  categorii active / citite
 * @returns {{ failingSince: string|null, brokenAlertSent: boolean, message: string|null }}
 *   `message` e de trimis acum; apelantul salveaza celelalte doua campuri DUPA trimitere.
 */
export function trackHealth(state, { selected, read, allFailed }, now) {
  if (read > 0 || selected === 0) return { ...HEALTHY, message: null };

  const previous = { failingSince: state.failingSince ?? null, brokenAlertSent: Boolean(state.brokenAlertSent) };
  // Limita zilnica ASP (429) nu spune nimic despre structura site-ului: nu pornim si nu oprim numaratoarea.
  if (!allFailed) return { ...previous, message: null };

  const failingSince = previous.failingSince ?? now.toISOString();
  const due = !previous.brokenAlertSent && now.getTime() - Date.parse(failingSince) >= BROKEN_AFTER_MS;
  return {
    failingSince,
    brokenAlertSent: previous.brokenAlertSent || due,
    message: due
      ? `⚠️ ${escapeMarkdownV2('De peste 3 ore nu pot citi calendarul ASP. Până se rezolvă, lipsa alertelor nu înseamnă că nu sunt locuri. Verifică manual și uită-te în Actions.')}`
      : null,
  };
}
