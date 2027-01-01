// Interogare LIVE (nu din state/cache) + construirea mesajului de raspuns pentru comanda
// "/acum". Extras separat ca sa fie refolosit atat de webhook-ul Vercel (raspuns instant)
// cat si, daca e nevoie, dintr-un script local.

import { fetchCategoryDates, RateLimitError } from './asp.js';
import { filterCurrentAndNextMonth, buildLiveNowMessage, buildAspBlockedMessage, tm } from './format.js';
import {
  DEFAULT_PREFS,
  selectCategories,
  filterCategoryResultsByPrefs,
  buildTargetNote,
} from './prefs.js';
import { DEFAULT_LANG } from './i18n.js';

// Orice varianta scurta, fara sa fim pretentiosi cu userul care scrie de pe telefon.
// `/status` NU mai e aici: e comanda adminului (starea checker-ului), nu un alias de /acum.
export const TRIGGER_COMMANDS = new Set(['/acum', '/live', '/check']);

// Raspunsul "/acum" trebuie sa incapa sub maxDuration (30s, vezi api/telegram-webhook.js)
// -- spre deosebire de verificarea periodica (secvential, fara presiune de timp), aici
// interogam toate categoriile IN PARALEL, cu retry mai scurt, plus un cache per-apel
// (vezi asp.js) care evita sa cerem de mai multe ori acelasi service ID / aceeasi lista
// de locatii.
const FAST_FETCH_OPTIONS = { retryDelays: [1500], timeoutMs: 6000 };

// Cele 3 apeluri inlantuite cu reincercari pot ajunge la ~40s cand ASP nu raspunde: functia era oprita
// la 30s fara niciun raspuns, iar Telegram retrimitea acelasi update (alte 8 cereri din cota).
const LIVE_BUDGET_MS = 18_000;

/**
 * Interogheaza LIVE (in paralel) categoriile alese in /setari si construieste mesajul de
 * raspuns. Citeste doar categoriile selectate -- mai putine cereri din cota ASP -- si taie
 * zilele de dupa tinta ("Pana la"), daca exista.
 */
export async function buildLiveReply(person, { now = new Date(), prefs = DEFAULT_PREFS, backupPerson = null, budgetMs = LIVE_BUDGET_MS, lang = DEFAULT_LANG } = {}) {
  const categories = selectCategories(prefs);
  if (categories.length === 0) {
    return {
      message: tm(lang, 'noCategories'),
      categoryResults: [],
      errors: [],
      rateLimitedUntil: null,
      backupRateLimitedUntil: null,
    };
  }

  // Failover per categorie (doar proprietarul, `backupPerson` = ASP_IDNP_2): la 429 pe `person` aceeasi
  // categorie se reia pe rezerva, ca in bucla CI (src/index.js). Cota e per IDNP, deci rezerva are
  // cota proprie. Fara `backupPerson` comportamentul ramane cel de dinainte (invitatii nu il au).
  const deadline = Date.now() + budgetMs;
  let rateLimitedUntil = null; // 429 pe `person`
  let backupRateLimitedUntil = null; // 429 pe `backupPerson`
  const fetchOne = async (category, cache) => {
    const options = { fetchOptions: { ...FAST_FETCH_OPTIONS, deadline }, cache };
    try {
      return await fetchCategoryDates(category, person, options);
    } catch (err) {
      if (!(err instanceof RateLimitError)) throw err;
      rateLimitedUntil = err.until;
      if (!backupPerson) throw err;
    }
    try {
      return await fetchCategoryDates(category, backupPerson, options);
    } catch (err) {
      if (err instanceof RateLimitError) backupRateLimitedUntil = err.until;
      throw err;
    }
  };

  const cache = new Map();
  const settled = await Promise.allSettled(categories.map((category) => fetchOne(category, cache)));

  const fetched = [];
  const errors = [];
  let limitedCategories = 0;
  settled.forEach((result, i) => {
    const category = categories[i];
    if (result.status === 'fulfilled') {
      fetched.push({ category, dates: filterCurrentAndNextMonth(result.value, now) });
    } else if (result.reason instanceof RateLimitError) {
      limitedCategories += 1;
    } else {
      errors.push([category.label, result.reason.message]);
    }
  });

  // Limita ASP (429) nu e un esec de citire ca oricare altul -- apelantul salveaza
  // `rateLimitedUntil` / `backupRateLimitedUntil` (userStore.setAspBlock) ca urmatoarele /acum sa nu
  // mai loveasca ASP, iar utilizatorul primeste motivul real + ora de reset, nu un vag
  // "8/8 n-au putut fi citite". Mesajul de blocare doar cand NICIO identitate n-a dat date.
  if (limitedCategories > 0 && fetched.length === 0) {
    const untils = [rateLimitedUntil, backupPerson ? backupRateLimitedUntil : null].filter(Boolean);
    const until = new Date(Math.min(...untils.map((d) => new Date(d).getTime())));
    return {
      message: buildAspBlockedMessage({ until, now, lang }),
      categoryResults: [],
      errors,
      rateLimitedUntil,
      backupRateLimitedUntil,
    };
  }

  const categoryResults = filterCategoryResultsByPrefs(prefs, fetched);
  let message = buildLiveNowMessage({ categoryResults, now, lang, note: buildTargetNote(prefs, now, lang) });
  const unread = categories.length - fetched.length;
  if (unread > 0) {
    message += `\n\n${tm(lang, 'liveUnread', unread, categories.length)}`;
  }

  return { message, categoryResults, errors, rateLimitedUntil, backupRateLimitedUntil };
}
