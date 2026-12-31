// "Sunt stricat": un mesaj cand nicio categorie nu s-a mai putut citi de 45 de minute si unul la
// revenire (doar daca oprirea a fost anuntata). Fara ele,
// o schimbare in API-ul ASP ar arata exact ca "nu sunt locuri libere". Logica pura (fara I/O),
// apelata de src/index.js, doar pentru proprietar.

import { escapeMarkdownV2 } from './format.js';

export const BROKEN_AFTER_MS = 45 * 60 * 1000;

const HEALTHY = { failingSince: null, brokenAlertSent: false };

function formatDuration(ms) {
  const total = Math.max(1, Math.round(ms / 60_000));
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return [hours > 0 && `${hours} h`, minutes > 0 && `${minutes} min`].filter(Boolean).join(' ');
}

/**
 * @param {object} state  state-ul dinaintea rularii (`failingSince`, `brokenAlertSent`)
 * @param {{ selected: number, read: number, allFailed: boolean }} run  categorii active / citite
 * @returns {{ failingSince: string|null, brokenAlertSent: boolean, message: string|null }}
 *   `message` e de trimis acum; apelantul salveaza celelalte doua campuri DUPA trimitere.
 */
export function trackHealth(state, { selected, read, allFailed }, now) {
  if (selected === 0) return { ...HEALTHY, message: null };
  if (read > 0) {
    if (!state.brokenAlertSent) return { ...HEALTHY, message: null };
    const lasted = state.failingSince ? ` după ${formatDuration(now.getTime() - Date.parse(state.failingSince))}` : '';
    return {
      ...HEALTHY,
      message: `✅ ${escapeMarkdownV2(`Văd din nou calendarul ASP${lasted}. Alertele merg ca înainte.`)}`,
    };
  }

  const previous = { failingSince: state.failingSince ?? null, brokenAlertSent: Boolean(state.brokenAlertSent) };
  // Limita zilnica ASP (429) nu spune nimic despre structura site-ului: nu pornim si nu oprim numaratoarea.
  if (!allFailed) return { ...previous, message: null };

  const failingSince = previous.failingSince ?? now.toISOString();
  const due = !previous.brokenAlertSent && now.getTime() - Date.parse(failingSince) >= BROKEN_AFTER_MS;
  return {
    failingSince,
    brokenAlertSent: previous.brokenAlertSent || due,
    message: due
      ? `⚠️ ${escapeMarkdownV2('De peste 45 de minute nu pot citi calendarul ASP. Până se rezolvă, lipsa alertelor nu înseamnă că nu sunt locuri. Verifică manual și uită-te în Actions.')}`
      : null,
  };
}
