// Notificari automate pentru invitatii aprobati: acelasi lucru ca pentru proprietar (doar alerta
// cand apare o zi mai devreme), dar pe datele FIECARUIA
// (IDNP-ul lui, cota ASP a lui) si cu state-ul lui in Redis. Rulat de api/notify-guests.js
// (Vercel), apelat din .github/workflows/check.yml dupa verificarea proprietarului -- NU din
// src/index.js: datele invitatilor sunt criptate cu USER_DATA_KEY, care ramane doar in
// Vercel (nu e copiata in GitHub), iar CI-ul ramane fara dependente.
//
// `userStore.js` e importat dinamic ca acest modul sa poata fi incarcat si fara `redis`.

import { fetchCategoryDates } from './asp.js';
import { checkPerson } from './check.js';
import { EMPTY_STATE } from './state.js';
import { normalizePrefs, selectCategories } from './prefs.js';
import { BUDGET_PER_IDNP, budgetInterval } from './stats.js';
import { escapeMarkdownV2 } from './format.js';
import { sendTelegramMessage, BOOKING_KEYBOARD } from './telegram.js';
import { syncAlerts, trackAlert } from './alerts.js';
import { hasValidConsent, buildConsentPrompt, CONSENT_KEYBOARD, CONSENT_RENEWAL_INTRO } from './consent.js';

// Optiunea de oprire trebuie sa fie vizibila in FIECARE mesaj automat, nu doar la inceput.
const OPT_OUT_FOOTER = `🔕 ${escapeMarkdownV2('Nu mai vrei notificări automate? Apasă /notificari')}`;

// Intervalul fiecarui invitat vine din bugetul lui: fiecare are cota lui ASP (~181-200 cereri/zi,
// BUDGET_PER_IDNP cu rezerva), iar o verificare costa cate o cerere per categorie activa in /setari.
// 1 categorie -> cat de des permite cota, 8 -> ~72 min (vezi budgetInterval in stats.js). Toleranta
// de 1 min: iteratiile CI au jitter de cateva secunde, fara ea un invitat la 17:58 min ar astepta
// inca o iteratie. Limita ramane bucla din CI: un invitat nu se verifica mai des decat bate ea
// (cadenta proprietarului).
const GUEST_INTERVAL_TOLERANCE_MS = 60 * 1000;

// Functia Vercel are 120s in total. Cu retry-ul implicit, o singura categorie agatata tine ~74s: rularea
// era oprita la jumatate, fara state salvat. Dupa buget nu mai pleaca nicio cerere ASP, iar invitatii
// neatinsi raman scadenti pentru rularea urmatoare.
const RUN_BUDGET_MS = 80_000;
const GUEST_FETCH_OPTIONS = { retryDelays: [2000], timeoutMs: 10_000 };

/** Intervalul de verificare al unui invitat (ms), dupa cate categorii urmareste. */
export function guestIntervalMs(prefs) {
  return budgetInterval({ budget: BUDGET_PER_IDNP, categoriesPerRun: selectCategories(prefs).length }) * 1000;
}

/** True daca invitatul n-a mai fost verificat de destul timp (sau niciodata). */
export function guestDueForCheck(state, now, intervalMs) {
  const last = state?.lastRun ? Date.parse(state.lastRun) : NaN;
  if (Number.isNaN(last)) return true;
  return now.getTime() - last >= intervalMs - GUEST_INTERVAL_TOLERANCE_MS;
}

function withFooter(message, footer) {
  return `${message}\n\n${footer}`;
}

async function runGuest({ store, telegram, guest, now, cache, deadline }) {
  const { chatId } = guest;

  // Motivul fiecarui "skipped" se logheaza cu chat_id (fara date personale), ca sa se vada de ce
  // un invitat n-a fost verificat -- altfel rezumatul "N sariti" nu spune care si de ce.
  const skip = (why) => {
    console.log(`[guest] chat=${chatId} skipped=${why}`);
    return 'skipped';
  };

  if (!(await store.isNotifyEnabled(chatId))) return skip('notify_off');
  const person = await store.getPerson(chatId);
  if (!person) return skip('not_registered'); // aprobat, dar inca neinregistrat

  // Fara acord valid (retras prin /sterge sau aviz nou) nu prelucram datele lui: nicio cerere
  // ASP. Cerem acordul o singura data la 3 zile, ca un invitat existent sa afle de ce s-au oprit.
  if (!hasValidConsent(await store.getConsent(chatId))) {
    if (await store.markConsentPrompted(chatId)) {
      await sendTelegramMessage(
        { botToken: telegram.botToken, chatId },
        `${CONSENT_RENEWAL_INTRO}\n\n${buildConsentPrompt()}`,
        CONSENT_KEYBOARD,
      );
    }
    return skip('no_consent');
  }
  const prefs = normalizePrefs(await store.getPrefs(chatId));
  // „Am programat”: nicio cerere ASP; state-ul gol face ca reluarea sa porneasca de la un baseline nou.
  if (prefs.paused) {
    await store.setGuestState(chatId, EMPTY_STATE());
    return skip('paused');
  }
  if (await store.getAspBlock(person.idnp)) return skip('asp_blocked'); // cota ASP a lui e epuizata

  const state = { ...EMPTY_STATE(), ...((await store.getGuestState(chatId)) ?? {}) };
  if (!guestDueForCheck(state, now, guestIntervalMs(prefs))) return skip('not_due'); // inca in intervalul lui
  if (Date.now() >= deadline) return skip('no_time');
  const fetchDates = (category, who, opts) =>
    fetchCategoryDates(category, who, { ...opts, fetchOptions: { ...GUEST_FETCH_OPTIONS, deadline } });
  const result = await checkPerson({ person, state, now, cache, prefs, fetchDates });
  console.log(
    `[guest] chat=${chatId} checked asp_429=${result.rateLimit ? `until=${new Date(result.rateLimit.until).toISOString()}` : 'no'} messages=${result.messages.length}`,
  );

  // Aceeasi blocare pe care o foloseste si /acum; fara mesaj, rularile urmatoare sar peste invitat.
  if (result.rateLimit) await store.setAspBlock(person.idnp, result.rateLimit.until);

  // Timpul s-a terminat inainte sa citim ceva: ramane scadent pentru rularea urmatoare.
  if (result.categoryResults.length === 0 && Date.now() >= deadline) return skip('no_time');

  const { messages } = result;
  const guestTelegram = { botToken: telegram.botToken, chatId };
  const sentAlerts = [];
  try {
    for (const message of messages) {
      const sent = await sendTelegramMessage(guestTelegram, withFooter(message, OPT_OUT_FOOTER), BOOKING_KEYBOARD);
      sentAlerts.push(sent?.message_id);
    }
  } catch (err) {
    // Refuz definitiv (403 = a blocat botul): pastram diff-ul vechi, dar notam verificarea. Altfel ar
    // parea mereu scadent si i-am citi calendarul la fiecare bataie a buclei, pana la 429.
    if (err.status >= 400 && err.status < 500 && err.status !== 429) {
      await store.setGuestState(chatId, { ...state, lastRun: now.toISOString() });
    }
    throw err;
  }

  // Salvat DUPA trimitere: daca Telegram a refuzat (eroare trecatoare), state-ul vechi ramane
  // si alerta se reincearca la urmatoarea rulare, in loc sa se piarda.
  // Intai alerta noua: daca editarile de mai jos sunt intrerupte, ea nu pleaca a doua oara.
  let { alerts } = result.nextState;
  for (const id of sentAlerts) alerts = trackAlert(alerts, id, result.alertedDays, now);
  const nextState = { ...result.nextState, alerts, lastRun: now.toISOString() };
  await store.setGuestState(chatId, nextState);
  const synced = await syncAlerts({
    alerts,
    categoryResults: result.categoryResults,
    telegram: guestTelegram,
    now,
    decorate: (text) => withFooter(text, OPT_OUT_FOOTER),
  });
  if (JSON.stringify(synced) !== JSON.stringify(alerts)) await store.setGuestState(chatId, { ...nextState, alerts: synced });
  return messages.length;
}

/**
 * Ruleaza verificarea pentru toti invitatii aprobati. Intoarce { checked, skipped, sent,
 * failed }. NU inchide conexiunea Redis: ruleaza intr-o functie Vercel (api/notify-guests.js)
 * a carei instanta calda e folosita si de webhook -- inchiderea ar rupe o cerere concurenta.
 */
export async function runGuests({ telegram, now = new Date(), cache = new Map(), budgetMs = RUN_BUDGET_MS }) {
  const deadline = Date.now() + budgetMs;
  const store = await import('./userStore.js');
  const summary = { checked: 0, skipped: 0, sent: 0, failed: 0 };

  const guests = (await store.listApprovedAccess()).filter((g) => String(g.chatId) !== String(telegram.chatId));
  for (const guest of guests) {
    // try/catch PER invitat: unul cu probleme (ex. a blocat botul -> Telegram 403) nu
    // trebuie sa opreasca restul.
    try {
      const outcome = await runGuest({ store, telegram, guest, now, cache, deadline });
      if (outcome === 'skipped') summary.skipped += 1;
      else {
        summary.checked += 1;
        summary.sent += outcome;
      }
    } catch (err) {
      summary.failed += 1;
      console.error(`invitat ${guest.chatId}: ${err.message}`);
    }
  }
  console.log(`invitati: ${summary.checked} verificati, ${summary.skipped} sariti, ${summary.sent} mesaje, ${summary.failed} esuati.`);
  return summary;
}
