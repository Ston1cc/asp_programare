// Alertele deja trimise se actualizeaza singure: cand ziua anuntata dispare din calendar, mesajul
// vechi e editat ("s-a ocupat"). O editare nu produce notificare pe telefon, deci nu incalca regula
// de liniste. In `state.alerts` stau doar id-ul mesajului si zilele publice anuntate, nu textul.

import { CATEGORIES } from './config.js';
import { buildAlertMessage, getLocalDateString } from './format.js';
import { BOOKING_KEYBOARD, editMessageText } from './telegram.js';

const MAX_ALERTS = 10;
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** Adauga mesajul tocmai trimis. Fara `messageId` nu avem ce edita, deci nu il urmarim. */
export function trackAlert(alerts, messageId, earlierDays, now) {
  if (!messageId || earlierDays.length === 0) return alerts;
  const items = earlierDays.map((e) => ({
    key: e.category.key,
    newDate: e.newDate,
    newTimeSlots: e.newTimeSlots,
    prevDate: e.prevDate,
  }));
  return [...alerts, { messageId, sentAt: now.toISOString(), items }].slice(-MAX_ALERTS);
}

function toEvents(items) {
  return items
    .map((item) => ({ ...item, category: CATEGORIES.find((c) => c.key === item.key) }))
    .filter((e) => e.category);
}

/**
 * Compara alertele urmarite cu zilele citite acum si editeaza mesajele ale caror zile au disparut.
 * Categoriile necitite in rularea asta nu schimba nimic. Nu arunca niciodata: la o pana trecatoare
 * alerta ramane neschimbata si se reincearca data viitoare; la un refuz definitiv (mesaj sters) o uitam.
 * Intoarce lista noua, fara alertele incheiate, expirate sau cu ziua deja trecuta.
 */
export async function syncAlerts({ alerts = [], categoryResults, telegram, now, decorate = (text) => text }) {
  const read = new Map(categoryResults.map(({ category, dates }) => [category.key, new Set(dates.map((d) => d.date))]));
  const today = getLocalDateString(now);
  const kept = [];
  let telegramDown = false;

  for (const alert of alerts) {
    if (now.getTime() - Date.parse(alert.sentAt) > MAX_AGE_MS) continue;
    // Ziua de azi sau una trecuta iese singura din calendar: asta nu inseamna ca s-a ocupat.
    const isLive = (item) => !item.gone && item.newDate > today;
    const items = alert.items.map((item) =>
      isLive(item) && read.has(item.key) && !read.get(item.key).has(item.newDate) ? { ...item, gone: true } : item,
    );
    const changed = items.some((item, i) => item !== alert.items[i]);

    if (changed) {
      if (telegramDown) {
        kept.push(alert);
        continue;
      }
      try {
        const text = decorate(buildAlertMessage({ earlierDays: toEvents(items), newLaterDays: [] }));
        // Butoanele raman: poate ziua a disparut tocmai pentru ca ai rezervat-o tu („Am programat”).
        await editMessageText(telegram.botToken, telegram.chatId, alert.messageId, text, BOOKING_KEYBOARD);
      } catch (err) {
        console.error(`Editarea alertei a esuat: ${err.message}`);
        if (err.status >= 400 && err.status < 500 && err.status !== 429) continue;
        telegramDown = true;
        kept.push(alert);
        continue;
      }
    }
    if (items.some(isLive)) kept.push({ ...alert, items });
  }
  return kept;
}
