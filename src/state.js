// Persistenta si logica de diff. Statul se comite inapoi in repo de catre workflow-ul CI
// (runnerul GH e efemer), deci acest fisier trateaza citirea/scrierea ca simplu JSON local.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

export const EMPTY_STATE = () => ({
  lastRun: null,
  lastHeartbeatDate: null,
  consecutiveFailures: 0,
  unread: [], // etichetele categoriilor care au esuat la ultima rulare (pentru /status)
  // Alarma "sunt stricat" (src/health.js): de cand nu se mai citeste nimic si daca s-a anuntat.
  failingSince: null,
  brokenAlertSent: false,
  earliest: {}, // { [categoryKey]: "YYYY-MM-DD" }
  slots: {}, // { "categoryKey|YYYY-MM-DD": { date, timeSlots } }
  initialized: {}, // { [categoryKey]: true } -- odata setat, categoria a fost deja evaluata
  // { [categoryKey]: "YYYY-MM-DD" } -- cea mai tarzie zi VAZUTA vreodata per categorie; doar creste
  // (ramane chiar daca ziua aceea se rezerva). O zi mai tarzie decat ea inseamna ca ASP a
  // extins calendarul (sau s-a schimbat luna in filterCurrentAndNextMonth), nu ca s-a eliberat
  // un loc -- nu se alerteaza. Vezi computeDiff.
  horizon: {},
  // Alertele trimise ale caror zile sunt inca libere: { messageId, sentAt, items }, vezi src/alerts.js.
  alerts: [],
  // ISO -- cat timp `now` e inainte de aceasta valoare, ASP a limitat IDNP-ul (HTTP 429,
  // cota zilnica) si NU facem nicio cerere; vezi RateLimitError in asp.js.
  rateLimitedUntil: null,
  // Cereri `dates` facute in ziua UTC curenta (cota ASP se reseteaza la 00:00 UTC) -- doar
  // pentru vizibilitate in loguri, ca sa aflam cota reala din date, nu din estimari.
  aspDaily: { date: null, count: 0 },
  // Aceleasi doua campuri, pentru identitatea de rezerva (ASP_IDNP_2) -- cota ei e separata.
  backupRateLimitedUntil: null,
  aspDailyBackup: { date: null, count: 0 },
  // Statistici despre cand apar locurile si programul de verificari derivat din ele -- vezi
  // src/stats.js. `nextIntervalSeconds` e citit de scripts/ci-loop.sh (null = cadenta fixa).
  stats: null,
  schedule: null,
  nextIntervalSeconds: null,
});

export async function loadState(path) {
  try {
    const raw = await readFile(path, 'utf-8');
    const parsed = JSON.parse(raw);
    return { ...EMPTY_STATE(), ...parsed };
  } catch (err) {
    if (err.code === 'ENOENT') {
      return EMPTY_STATE();
    }
    throw err;
  }
}

export async function saveState(path, state) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(state, null, 2) + '\n', 'utf-8');
}

function slotKey(categoryKey, date) {
  return `${categoryKey}|${date}`;
}

/**
 * Compara zilele curente (per categorie, deja filtrate pe luna curenta + urmatoarea)
 * cu statul anterior. Intoarce evenimentele clasificate si noul state (neschimbat inca
 * pe disc -- apelantul decide cand salveaza).
 *
 * Evenimente:
 *  - earlierDays: earliest a scazut pentru o categorie (alerta prioritara)
 *  - newLaterDays: zile noi, dar nu mai devreme decat earliest curent
 *  - (zilele disparute si scaderile de earliest nu genereaza alerta, doar se reflecta in state)
 *
 * O categorie evaluata pentru PRIMA data (niciodata in `state.initialized`) doar isi
 * stabileste baseline-ul, fara niciun eveniment -- altfel prima rulare ar trimite o
 * alerta "record" pentru fiecare categorie, ceea ce n-are sens (nu exista fata de ce
 * sa fie "mai devreme") si ar dubla tot continutul heartbeat-ului din aceeasi zi.
 */
/**
 * Scoate complet din state categoriile pe care userul nu le (mai) urmareste (/setari): minimul,
 * zilele si marcajul `initialized`. La reactivare, prima citire redevine un baseline silentios
 * -- altfel s-ar compara cu un state invechit si ar aparea alerte "record" false. NU se aplica
 * categoriilor citite fara succes in aceasta rulare (esec izolat / 429): acelea isi pastreaza
 * state-ul, vezi computeDiff.
 */
export function forgetCategories(state, categoryKeys) {
  if (categoryKeys.length === 0) return state;
  const drop = new Set(categoryKeys);
  const earliest = { ...state.earliest };
  const initialized = { ...state.initialized };
  const horizon = { ...state.horizon };
  for (const key of drop) {
    delete earliest[key];
    delete initialized[key];
    delete horizon[key];
  }
  const slots = Object.fromEntries(Object.entries(state.slots).filter(([key]) => !drop.has(key.split('|')[0])));
  // Nu mai citim categoria, deci nu mai stim daca ziua anuntata e libera: nu o mai urmarim.
  const alerts = (state.alerts ?? [])
    .map((a) => ({ ...a, items: a.items.filter((item) => !drop.has(item.key)) }))
    .filter((a) => a.items.length > 0);
  return { ...state, earliest, initialized, slots, horizon, alerts };
}

export function computeDiff(state, categoryResults, { inWindow = null } = {}) {
  // Categoriile care NU au fost citite in aceasta rulare (esec izolat, sau oprite de un 429
  // la mijloc) isi pastreaza slot-urile -- altfel la urmatoarea citire reusita fiecare zi ar
  // aparea ca "noua" si ar declansa o alerta falsa pentru toate.
  const fetchedKeys = new Set(categoryResults.map(({ category }) => category.key));
  const newSlots = {};
  for (const [key, value] of Object.entries(state.slots)) {
    if (!fetchedKeys.has(key.split('|')[0])) newSlots[key] = value;
  }
  const newEarliest = { ...state.earliest };
  const newInitialized = { ...state.initialized };
  const newHorizon = { ...state.horizon };
  const earlierDays = [];
  const newLaterDays = [];
  // Zile aparute dincolo de orizontul de pana acum (calendar extins) -- raportate doar pentru
  // loguri, niciodata ca alerta.
  const horizonDays = [];

  for (const { category, dates } of categoryResults) {
    const sortedDates = [...dates].sort((a, b) => a.date.localeCompare(b.date));
    const newMin = sortedDates.length > 0 ? sortedDates[0].date : null;
    const newMax = sortedDates.length > 0 ? sortedDates[sortedDates.length - 1].date : null;
    const prevMin = state.earliest[category.key] ?? null;
    const wasInitialized = Boolean(state.initialized?.[category.key]);

    // Orizontul de pana acum. Un state vechi (fara `horizon`) il deduce din slot-urile salvate,
    // altfel prima rulare dupa update ar alerta pentru fiecare zi de la finalul calendarului.
    // null = categoria n-a avut niciodata zile: orice zi aparuta e prima, deci se alerteaza ca pana acum.
    let prevHorizon = state.horizon?.[category.key] ?? null;
    if (prevHorizon === null) {
      const prefix = `${category.key}|`;
      for (const [k, v] of Object.entries(state.slots)) {
        if (k.startsWith(prefix) && (prevHorizon === null || v.date > prevHorizon)) prevHorizon = v.date;
      }
    }
    const beyondHorizon = (date) => prevHorizon !== null && date > prevHorizon;

    // Recordul se masoara in fereastra userului (`inWindow(category, date)`, vezi prefs.js) cand
    // exista una: cu "Ultimul examen" setat, zilele dinainte de prima data rezervabila sunt ascunse,
    // deci "mai devreme" inseamna mai devreme decat cea mai apropiata zi REZERVABILA stiuta, nu decat
    // un minim ascuns. Fara fereastra, recordMin/prevRecordMin sunt exact newMin/prevMin.
    const inWin = inWindow ? (date) => inWindow(category, date) : () => true;
    let recordMin = newMin;
    let prevRecordMin = prevMin;
    if (inWindow) {
      recordMin = sortedDates.find((d) => inWin(d.date))?.date ?? null;
      prevRecordMin = null;
      const prefix = `${category.key}|`;
      for (const [k, v] of Object.entries(state.slots)) {
        if (k.startsWith(prefix) && inWin(v.date) && (prevRecordMin === null || v.date < prevRecordMin)) prevRecordMin = v.date;
      }
    }

    // Un singur eveniment "record" per categorie (pe recordMin), nu per zi -- vezi mai jos. Un
    // recordMin dincolo de orizont (tot ce era mai devreme s-a rezervat/expirat) nu e un loc eliberat.
    const recordBroken =
      wasInitialized &&
      recordMin !== null &&
      (prevRecordMin === null || recordMin < prevRecordMin) &&
      !beyondHorizon(recordMin);

    for (const { date, timeSlots } of sortedDates) {
      const key = slotKey(category.key, date);
      newSlots[key] = { date, timeSlots };

      if (!wasInitialized) continue; // baseline silentios, fara evenimente

      const isNew = !(key in state.slots);
      if (!isNew) continue;

      if (beyondHorizon(date)) {
        horizonDays.push({ category, date, timeSlots });
        continue;
      }
      // Ziua care a stabilit noul record e deja raportata prin earlierDays mai jos;
      // orice alta zi noua (indiferent daca e sub vechiul prevMin sau nu) e "later".
      if (recordBroken && date === recordMin) continue;
      newLaterDays.push({ category, date, timeSlots });
    }

    if (newMax !== null && (prevHorizon === null || newMax > prevHorizon)) newHorizon[category.key] = newMax;
    else if (prevHorizon !== null) newHorizon[category.key] = prevHorizon;

    if (recordBroken) {
      earlierDays.push({
        category,
        newDate: recordMin,
        newTimeSlots: sortedDates.find((d) => d.date === recordMin).timeSlots,
        prevDate: prevRecordMin,
      });
    }

    if (newMin !== null) {
      newEarliest[category.key] = newMin;
    } else {
      delete newEarliest[category.key];
    }
    newInitialized[category.key] = true;
  }

  const nextState = {
    ...state,
    earliest: newEarliest,
    slots: newSlots,
    initialized: newInitialized,
    horizon: newHorizon,
  };

  return { earlierDays, newLaterDays, horizonDays, nextState };
}
