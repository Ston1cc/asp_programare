// Verificarea unei singure persoane: fetch pe toate categoriile, diff fata de state-ul ei,
// alerta pentru zile mai devreme (singurul mesaj automat, din 16.12.2026). Partajata intre proprietar (src/index.js, state in fisier) si
// invitati (src/guests.js, state in Redis) ca logica sa nu fie duplicata. Nu trimite nimic
// si nu scrie nimic -- intoarce mesajele si noul state, apelantul decide ce face cu ele.

import { CATEGORIES } from './config.js';
import { fetchCategoryDates, RateLimitError } from './asp.js';
import { computeDiff, forgetCategories } from './state.js';
import {
  DEFAULT_PREFS,
  applyPrefsToEvents,
  hasDateWindow,
  selectCategories,
  withinWindow,
} from './prefs.js';
import { filterCurrentAndNextMonth, buildAlertMessage } from './format.js';

/**
 * `cache` (optional, un Map per rulare) -- partajat intre persoane: get-service/locations
 * nu contin IDNP, deci raspunsul e acelasi pentru toti; doar `dates` se cere per persoana.
 *
 * Intoarce { nextState, messages, categoryResults, errors, rateLimit, attempted,
 * events, alertedDays }. `alertedDays` = zilele din alerta, pentru src/alerts.js. `messages` = doar alerta pentru zile mai devreme (sau nimic): nu exista rezumat
 * zilnic, mesaj de pornire, de limita ASP sau de esec.
 * La prima RateLimitError opreste bucla -- restul categoriilor ar primi acelasi 429.
 *
 * `prefs` (src/prefs.js, /setari): categoriile dezactivate NU se citesc (cota ASP) si sunt uitate
 * din state (forgetCategories) -- la reactivare au un baseline nou, deci fara "record" fals.
 * Filtrul pe data ("Pana la"/"Ultimul examen") ramane doar de afisare.
 */
export async function checkPerson({ person, state, now = new Date(), cache, categories, prefs = DEFAULT_PREFS, lang, fetchDates = fetchCategoryDates }) {
  // Se citesc DOAR categoriile active din /setari (mai putine cereri din cota ASP). `categories`
  // explicit are prioritate (teste).
  // In pauza („Am programat”) nu se citeste nimic si totul e uitat: la reluare, baseline silentios.
  const toFetch = prefs.paused ? [] : (categories ?? selectCategories(prefs));
  const categoryResults = [];
  const errors = [];
  let rateLimit = null;
  let attempted = 0;

  for (const category of toFetch) {
    try {
      // Numarat inainte de fetch: aproximeaza cererile `dates` (get-service/locations nu au
      // IDNP si nu conteaza la cota).
      attempted += 1;
      const dates = await fetchDates(category, person, { cache });
      categoryResults.push({ category, dates: filterCurrentAndNextMonth(dates, now) });
    } catch (err) {
      if (err instanceof RateLimitError) {
        console.error(`[${category.key}] ${err.message}`);
        rateLimit = err;
        break;
      }
      console.error(`[${category.key}] esuat: ${err.message}`);
      errors.push([category.label, err.message]);
    }
  }

  const messages = [];
  let alertedDays = [];

  // Categoriile dezactivate nu se mai citesc, deci le uitam din state: la reactivare, prima citire
  // e un baseline silentios, nu o comparatie cu date vechi (alerte "record" false). Se face si
  // cand nu s-a citit nimic, ca state-ul sa reflecte mereu setarile curente.
  const toFetchKeys = new Set(toFetch.map((c) => c.key));
  let nextState = forgetCategories(
    state,
    CATEGORIES.filter((c) => !toFetchKeys.has(c.key)).map((c) => c.key),
  );
  // Evenimentele brute din diff (inainte de filtrarea dupa preferinte) -- pentru statistici (stats.js).
  let events = { earlierDays: [], newLaterDays: [] };
  if (categoryResults.length > 0) {
    const inWindow = hasDateWindow(prefs) ? (category, date) => withinWindow(category, date, prefs) : null;
    const { earlierDays, newLaterDays, horizonDays, nextState: computedState } = computeDiff(nextState, categoryResults, { inWindow });
    nextState = computedState;
    // `horizonDays` (zile mai tarzii decat cea mai tarzie vazuta pana acum = calendar extins / luna
    // noua intrata in fereastra) NU se alerteaza si nu intra in `events`: nici in statistici, ca
    // orarul adaptiv sa urmeze locurile eliberate, nu cresterea calendarului.
    if (horizonDays.length > 0) console.log(`${horizonDays.length} zile noi dincolo de orizont -- fara alerta.`);
    events = { earlierDays, newLaterDays };
    // Implicit, doar zilele MAI DEVREME decat minimul precedent declanseaza o alerta. Zilele noi
    // dar mai tarzii (`newLaterDays` din computeDiff) nu sunt trimise: nu ajuta pe nimeni sa se
    // programeze mai repede si erau doar zgomot. computeDiff le calculeaza oricum, ca sa isi
    // tina `slots` la zi.
    // Actualizat 01.12.2026: NICIUN caz nu mai alerteaza zile noi mai tarzii, nici cu fereastra
    // ("Pana la" / "Ultimul examen"). Cu fereastra, recordul se masoara in interiorul ei (computeDiff
    // primeste `inWindow`): alerta = o zi mai devreme decat cea mai apropiata zi rezervabila stiuta.
    const alerted = applyPrefsToEvents(prefs, { earlierDays, newLaterDays: [] });
    alertedDays = alerted.earlierDays;
    const alertMsg = buildAlertMessage(alerted, lang);
    if (alertMsg) messages.push(alertMsg);
  }

  return { nextState, messages, categoryResults, errors, rateLimit, attempted, events, alertedDays };
}
