// /setari: trimitere, datele scrise ca raspuns si butoanele `pref:`.

import { UNAVAILABLE_MESSAGE, replyTo, guestKeyboardFor } from './reply.js';
import { answerCallbackQuery, editMessageText, ACUM_KEYBOARD } from '../telegram.js';
import { escapeMarkdownV2, getLocalDateString } from '../format.js';
import {
  PREF_FROM_PROMPT,
  PREF_BEFORE_PROMPT,
  PREF_LAST_EXAM_PROMPT,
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
import { setPendingRegistration, clearPendingRegistration, getAccess, getPrefs, setPrefs, getStatus } from '../userStore.js';

// --- /setari: trimitere, "Pana la" (pending), callback-uri --------------------------------

/** Textul /setari, cu cadenta reala: proprietarul dupa bugetul lui, invitatul nu mai des decat bucla. */
async function settingsText(chatId, prefs) {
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
  return buildSettingsSummary(buildCheckLine(prefs, seconds));
}

export async function sendSettings(botToken, chatId, errorKeyboard) {
  let prefs;
  try {
    prefs = normalizePrefs(await getPrefs(chatId));
  } catch (err) {
    console.error('Eroare la citirea setarilor (Redis):', err.message);
    await replyTo(botToken, chatId, UNAVAILABLE_MESSAGE, errorKeyboard);
    return;
  }
  await replyTo(botToken, chatId, await settingsText(chatId, prefs), buildSettingsKeyboard(prefs));
}

// Pasii `pending` care citesc o data din /setari -> campul din prefs pe care il seteaza.
export const PREF_DATE_STEPS = { prefFrom: 'from', prefBefore: 'before', prefLastExam: 'lastExam' };

// Butonul din /setari (`pref:<cale>`) -> pasul `pending` si intrebarea trimisa.
const PREF_DATE_BUTTONS = {
  from: { step: 'prefFrom', prompt: PREF_FROM_PROMPT },
  before: { step: 'prefBefore', prompt: PREF_BEFORE_PROMPT },
  lastexam: { step: 'prefLastExam', prompt: PREF_LAST_EXAM_PROMPT },
};

const PREF_DATE_NAMES = { from: 'Data „De la"', before: 'Data „Până la"', lastExam: 'Data ultimului examen' };

/**
 * Raspunsul la promptul "De la" / "Pana la" / "Ultimul examen" (`pending.step` din PREF_DATE_STEPS).
 * Intoarce true daca mesajul a fost tratat aici; false daca era o comanda (`/...`) -- atunci
 * cererea se anuleaza si apelantul continua sa proceseze comanda normal, in loc s-o valideze
 * ca pe o data.
 */
export async function handlePrefDate(botToken, chatId, step, rawText, keyboard) {
  if (rawText.startsWith('/')) {
    await clearPendingRegistration(chatId);
    return false;
  }
  const field = PREF_DATE_STEPS[step];
  const result = parsePrefDateInput(rawText);
  if (!result.ok) {
    await replyTo(
      botToken,
      chatId,
      `❌ ${escapeMarkdownV2('Dată invalidă — folosește DD.MM.YYYY sau YYYY-MM-DD, ori 0 ca să o ștergi.')}`,
      keyboard,
    );
    return true;
  }
  const prefs = normalizePrefs(await getPrefs(chatId));
  const next = { ...prefs, [field]: result.date };
  // O fereastra goala n-ar da niciodata alerte, fara niciun semn -- o refuzam; `pending` ramane, userul
  // rescrie. Stergerea (0) trece mereu, altfel dintr-o fereastra deja goala n-ar mai putea iesi.
  let refusal = null;
  if (result.date && next.before) {
    if (field === 'before' && next.before < getLocalDateString()) refusal = '„Până la" e în trecut.';
    else if (next.from && next.from > next.before) refusal = '„De la" nu poate fi după „Până la".';
    else if (next.lastExam && next.lastExam > next.before) refusal = '„Ultimul examen" nu poate fi după „Până la".';
  }
  if (refusal) {
    await replyTo(botToken, chatId, `❌ ${escapeMarkdownV2(`${refusal} Scrie altă dată, ori 0 ca să o ștergi.`)}`, keyboard);
    return true;
  }
  await setPrefs(chatId, next);
  await clearPendingRegistration(chatId);
  const done = PREF_DATE_NAMES[field];
  await replyTo(
    botToken,
    chatId,
    escapeMarkdownV2(result.date ? `✅ ${done} a fost setată. Vezi mai jos.` : `✅ ${done} a fost ștearsă.`),
    keyboard,
  );
  await sendSettings(botToken, chatId, keyboard);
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
  if (!isOwner && (await getAccess(fromId))?.status !== 'approved') {
    await answerCallbackQuery(botToken, cq.id, 'Nu ai acces.');
    return;
  }

  if (Object.hasOwn(PREF_DATE_BUTTONS, path)) {
    const { step, prompt } = PREF_DATE_BUTTONS[path];
    await setPendingRegistration(fromId, { step });
    await answerCallbackQuery(botToken, cq.id, '');
    await replyTo(
      botToken,
      fromId,
      prompt,
      isOwner ? ACUM_KEYBOARD : await guestKeyboardFor(fromId),
    );
    return;
  }

  const prefs = togglePref(normalizePrefs(await getPrefs(fromId)), path);
  await setPrefs(fromId, prefs);
  await answerCallbackQuery(botToken, cq.id, '');
  if (cq.message?.chat?.id != null && cq.message?.message_id != null) {
    try {
      await editMessageText(botToken, cq.message.chat.id, cq.message.message_id, await settingsText(fromId, prefs), buildSettingsKeyboard(prefs));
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
  if (fromId == null || (String(fromId) !== String(ownerId) && (await getAccess(fromId))?.status !== 'approved')) {
    await answerCallbackQuery(botToken, cq.id, 'Nu ai acces.');
    return;
  }
  await setPrefs(fromId, { ...normalizePrefs(await getPrefs(fromId)), paused: true });
  await answerCallbackQuery(botToken, cq.id, 'Alertele sunt oprite.');
  await replyTo(
    botToken,
    fromId,
    escapeMarkdownV2('🎉 Felicitări! Am oprit alertele automate. /acum merge în continuare. Dacă ai apăsat din greșeală sau vrei iar alerte, apasă butonul de mai jos.'),
    { inline_keyboard: [[{ text: '▶️ Pornește alertele', callback_data: 'pref:resume' }]] },
  );
}
