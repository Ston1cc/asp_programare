// /setari: trimitere, datele scrise ca raspuns si butoanele `pref:`.

import { chatLang, replyTo, guestKeyboardFor } from './reply.js';
import { answerCallbackQuery, editMessageText, ACUM_KEYBOARD } from '../telegram.js';
import { getLocalDateString, tm } from '../format.js';
import { LANGUAGE_KEYBOARD, LANGUAGE_PROMPT, isLang, t } from '../i18n.js';
import {
  MIN_GAP_DAYS,
  normalizePrefs,
  togglePref,
  parsePrefDateInput,
  buildSettingsKeyboard,
  buildSettingsSummary,
  buildCheckLine,
  selectCategories,
} from '../prefs.js';
import { BUDGET_PER_IDNP, budgetInterval } from '../stats.js';
import { loadConfig } from '../config.js';
import { setPendingRegistration, clearPendingRegistration, getAccess, getPrefs, setPrefs, getStatus, setLang } from '../userStore.js';

// --- /setari: trimitere, "Pana la" (pending), callback-uri --------------------------------

/** Textul /setari, cu cadenta reala: proprietarul dupa bugetul lui, invitatul nu mai des decat bucla. */
async function settingsText(chatId, prefs, lang) {
  const cfg = loadConfig();
  const isOwner = String(chatId) === String(cfg.telegram.chatId);
  const budget = BUDGET_PER_IDNP * (isOwner && cfg.backupPerson ? 2 : 1);
  let seconds = budgetInterval({ budget, categoriesPerRun: selectCategories(prefs).length });
  if (!isOwner) {
    try {
      seconds = Math.max(seconds, (await getStatus('owner'))?.nextIntervalSeconds ?? 0);
    } catch (err) {
      console.error('Eroare la citirea cadentei (Redis):', err.message);
    }
  }
  return buildSettingsSummary(buildCheckLine(prefs, seconds, lang), lang);
}

export async function sendSettings(botToken, chatId, errorKeyboard, lang) {
  let prefs;
  try {
    prefs = normalizePrefs(await getPrefs(chatId));
  } catch (err) {
    console.error('Eroare la citirea setarilor (Redis):', err.message);
    await replyTo(botToken, chatId, tm(lang, 'unavailable'), errorKeyboard);
    return;
  }
  await replyTo(botToken, chatId, await settingsText(chatId, prefs, lang), buildSettingsKeyboard(prefs, new Date(), lang));
}

// Pasii `pending` care citesc o data din /setari -> campul din prefs pe care il seteaza.
export const PREF_DATE_STEPS = { prefFrom: 'from', prefBefore: 'before', prefLastExam: 'lastExam' };

// Butonul din /setari (`pref:<cale>`) -> pasul `pending` si intrebarea trimisa.
const PREF_DATE_BUTTONS = {
  from: { step: 'prefFrom', ask: (lang) => tm(lang, 'askFrom') },
  before: { step: 'prefBefore', ask: (lang) => tm(lang, 'askBefore') },
  lastexam: { step: 'prefLastExam', ask: (lang) => tm(lang, 'askLastExam', MIN_GAP_DAYS.teoretic, MIN_GAP_DAYS.practic) },
};

/**
 * Raspunsul la promptul "De la" / "Pana la" / "Ultimul examen" (`pending.step` din PREF_DATE_STEPS).
 * Intoarce true daca mesajul a fost tratat aici; false daca era o comanda (`/...`) -- atunci
 * cererea se anuleaza si apelantul continua sa proceseze comanda normal, in loc s-o valideze
 * ca pe o data.
 */
export async function handlePrefDate(botToken, chatId, step, rawText, keyboard, lang) {
  if (rawText.startsWith('/')) {
    await clearPendingRegistration(chatId);
    return false;
  }
  const field = PREF_DATE_STEPS[step];
  const result = parsePrefDateInput(rawText);
  if (!result.ok) {
    await replyTo(botToken, chatId, tm(lang, 'badPrefDate'), keyboard);
    return true;
  }
  const prefs = normalizePrefs(await getPrefs(chatId));
  const next = { ...prefs, [field]: result.date };
  // O fereastra goala n-ar da niciodata alerte, fara niciun semn -- o refuzam; `pending` ramane, userul
  // rescrie. Stergerea (0) trece mereu, altfel dintr-o fereastra deja goala n-ar mai putea iesi.
  let refusal = null;
  if (result.date && next.before) {
    if (field === 'before' && next.before < getLocalDateString()) refusal = 'beforeInPast';
    else if (next.from && next.from > next.before) refusal = 'fromAfterBefore';
    else if (next.lastExam && next.lastExam > next.before) refusal = 'lastExamAfterBefore';
  }
  if (refusal) {
    await replyTo(botToken, chatId, tm(lang, refusal), keyboard);
    return true;
  }
  await setPrefs(chatId, next);
  await clearPendingRegistration(chatId);
  await sendSettings(botToken, chatId, keyboard, lang);
  return true;
}

/**
 * Butoanele din /setari (`pref:<cale>`). Spre deosebire de approve:/deny: (doar proprietarul),
 * sunt permise oricarui chat cu acces -- si e sigur pentru ca payload-ul NU poarta niciodata un
 * chat_id tinta: actiunea se aplica mereu lui `cq.from.id`, identitatea confirmata de Telegram,
 * deci nimeni nu poate modifica setarile altcuiva apasand un buton.
 */
export async function handlePrefCallback(cfg, cq, path) {
  const { botToken, chatId: ownerId } = cfg.telegram;
  const fromId = cq.from?.id;
  if (fromId == null) {
    await answerCallbackQuery(botToken, cq.id, '');
    return;
  }
  const isOwner = String(fromId) === String(ownerId);
  const lang = await chatLang(fromId, isOwner ? null : cq.from);
  if (!isOwner && (await getAccess(fromId))?.status !== 'approved') {
    await answerCallbackQuery(botToken, cq.id, t(lang, 'toastNoAccess'));
    return;
  }

  if (Object.hasOwn(PREF_DATE_BUTTONS, path)) {
    const { step, ask } = PREF_DATE_BUTTONS[path];
    await setPendingRegistration(fromId, { step });
    await answerCallbackQuery(botToken, cq.id, '');
    await replyTo(
      botToken,
      fromId,
      ask(lang),
      isOwner ? ACUM_KEYBOARD : await guestKeyboardFor(fromId),
    );
    return;
  }

  const prefs = togglePref(normalizePrefs(await getPrefs(fromId)), path);
  await setPrefs(fromId, prefs);
  await answerCallbackQuery(botToken, cq.id, '');
  if (cq.message?.chat?.id != null && cq.message?.message_id != null) {
    try {
      await editMessageText(botToken, cq.message.chat.id, cq.message.message_id, await settingsText(fromId, prefs, lang), buildSettingsKeyboard(prefs, new Date(), lang));
    } catch (err) {
      // "message is not modified" (path necunoscut / dublu-tap) -- inofensiv.
      console.error('Eroare la editarea setarilor:', err.message);
    }
  }
}

/**
 * „✅ Am programat” de sub o alerta. Opreste alertele imediat; mesajul de raspuns are butonul de
 * reluare, deci un tap gresit se repara cu inca unul. Alerta insasi nu se editeaza. Ca `pref:`,
 * actioneaza doar pe `cq.from.id`.
 */
export async function handleBookedCallback(cfg, cq) {
  const { botToken, chatId: ownerId } = cfg.telegram;
  const fromId = cq.from?.id;
  const isOwner = String(fromId) === String(ownerId);
  const lang = await chatLang(fromId, isOwner ? null : cq.from);
  if (fromId == null || (!isOwner && (await getAccess(fromId))?.status !== 'approved')) {
    await answerCallbackQuery(botToken, cq.id, t(lang, 'toastNoAccess'));
    return;
  }
  await setPrefs(fromId, { ...normalizePrefs(await getPrefs(fromId)), paused: true });
  await answerCallbackQuery(botToken, cq.id, '');
  await replyTo(botToken, fromId, tm(lang, 'bookedReply'), {
    inline_keyboard: [[{ text: t(lang, 'btnResume'), callback_data: 'pref:resume' }]],
  });
}

// --- Limba ---------------------------------------------------------------------------------

export async function sendLanguagePicker(botToken, chatId) {
  await replyTo(botToken, chatId, LANGUAGE_PROMPT, LANGUAGE_KEYBOARD);
}

/**
 * Butoanele de limba (`lang:ro|ru|en`, `lang:ask` din /setari). Permise oricui, si inainte de aprobare:
 * avizul de confidentialitate trebuie inteles inainte de acord. Doar pe `cq.from.id`, ca `pref:`.
 */
export async function handleLanguageCallback(cfg, cq, choice) {
  const { botToken } = cfg.telegram;
  const fromId = cq.from?.id;
  await answerCallbackQuery(botToken, cq.id, '');
  if (fromId == null) return;
  if (choice === 'ask') {
    await sendLanguagePicker(botToken, fromId);
    return;
  }
  if (!isLang(choice)) return;
  await setLang(fromId, choice);
  if (cq.message?.chat?.id == null || cq.message?.message_id == null) return;
  try {
    await editMessageText(botToken, cq.message.chat.id, cq.message.message_id, tm(choice, 'langSaved'));
  } catch (err) {
    console.error('Eroare la editarea mesajului de limba:', err.message);
  }
}
