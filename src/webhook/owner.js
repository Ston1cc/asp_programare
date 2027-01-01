// Comenzile proprietarului.

import { chatLang, replyTo, buildApproveKeyboard } from './reply.js';
import { runOwnerLiveCheck } from './live-check.js';
import { sendSettings, sendLanguagePicker, PREF_DATE_STEPS, handlePrefDate } from './settings.js';
import { TRIGGER_COMMANDS } from '../live.js';
import { sendTelegramMessage, ACUM_KEYBOARD } from '../telegram.js';
import { escapeMarkdownV2, tm } from '../format.js';
import { LANGUAGE_COMMANDS } from '../i18n.js';
import { SETTINGS_COMMAND, normalizePrefs } from '../prefs.js';
import { buildStatusMessage } from '../status.js';
import { buildStatsMessage } from '../stats.js';
import {
  STATUS_COMMAND,
  STATS_COMMAND,
  HELP_COMMAND,
  LIST_USERS_COMMAND,
  REVOKE_COMMAND,
  KEEP_COMMAND,
  LIST_REQUESTS_COMMAND,
  buildHelpMessage,
  formatAccessRequestText,
  formatAccessListLine,
} from '../registration.js';
import {
  getPerson,
  deletePerson,
  getPendingRegistration,
  clearPendingRegistration,
  getAccess,
  deleteAccess,
  listApprovedAccess,
  listAllAccess,
  getAspBlock,
  isNotifyEnabled,
  deleteGuestNotifyData,
  deleteConsent,
  getPrefs,
  getStatus,
} from '../userStore.js';

/**
 * /status (doar admin): starea checker-ului (trimisa de CI la api/notify-guests.js), a limitei
 * ASP, a invitatilor si setarile adminului -- ca sa nu mai trebuiasca citite logurile GitHub.
 */
async function handleOwnerStatus(cfg) {
  const { botToken, chatId } = cfg.telegram;
  const [owner, guests, all, ownerBlockedUntil, rawPrefs] = await Promise.all([
    getStatus('owner'),
    getStatus('guests'),
    listAllAccess(),
    getAspBlock(cfg.person.idnp),
    getPrefs(chatId),
  ]);
  const approved = all.filter((r) => r.status === 'approved');
  const registered = (await Promise.all(approved.map((r) => getPerson(r.chatId)))).filter(Boolean).length;
  const notifyOff = (await Promise.all(approved.map((r) => isNotifyEnabled(r.chatId)))).filter((on) => !on).length;
  const counts = {
    approved: approved.length,
    registered,
    notifyOff,
    pending: all.filter((r) => r.status === 'pending').length,
  };
  await replyTo(
    botToken,
    chatId,
    buildStatusMessage({ owner, guests, counts, ownerBlockedUntil, prefs: normalizePrefs(rawPrefs) }),
    ACUM_KEYBOARD,
  );
}

export async function handleOwnerMessage(cfg, rawText, text) {
  const { botToken, chatId } = cfg.telegram;
  const lang = await chatLang(chatId);

  // Raspunsul la "📅 Până la" (setat de butonul din /setari). Citirea pending-ului e
  // best-effort: daca Redis nu raspunde, restul comenzilor adminului merg ca inainte.
  let pending = null;
  try {
    pending = await getPendingRegistration(chatId);
  } catch (err) {
    console.error('Eroare la citirea pending (owner):', err.message);
  }
  if ((pending?.step ?? '') in PREF_DATE_STEPS && (await handlePrefDate(botToken, chatId, pending.step, rawText, ACUM_KEYBOARD, lang))) {
    return;
  }

  if (text === HELP_COMMAND) {
    await replyTo(botToken, chatId, buildHelpMessage({ isOwner: true, lang }), ACUM_KEYBOARD);
    return;
  }

  if (text === STATS_COMMAND) {
    try {
      const owner = await getStatus('owner');
      await replyTo(
        botToken,
        chatId,
        buildStatsMessage({ stats: owner?.stats, schedule: owner?.schedule, nextIntervalSeconds: owner?.nextIntervalSeconds }),
        ACUM_KEYBOARD,
      );
    } catch (err) {
      console.error('Eroare la /statistici:', err.message);
      await replyTo(botToken, chatId, tm(lang, 'unavailable'), ACUM_KEYBOARD);
    }
    return;
  }

  if (text === STATUS_COMMAND) {
    try {
      await handleOwnerStatus(cfg);
    } catch (err) {
      console.error('Eroare la /status:', err.message);
      await replyTo(botToken, chatId, tm(lang, 'unavailable'), ACUM_KEYBOARD);
    }
    return;
  }

  if (text === SETTINGS_COMMAND) {
    await sendSettings(botToken, chatId, ACUM_KEYBOARD, lang);
    return;
  }

  if (LANGUAGE_COMMANDS.has(text)) {
    await sendLanguagePicker(botToken, chatId);
    return;
  }

  if (text === LIST_USERS_COMMAND) {
    let list = [];
    try {
      list = await listApprovedAccess();
    } catch (err) {
      await replyTo(botToken, chatId, escapeMarkdownV2(`Eroare la citirea listei: ${err.message}`), ACUM_KEYBOARD);
      return;
    }
    const body =
      list.length === 0
        ? escapeMarkdownV2('Niciun utilizator aprobat momentan.')
        : list
            .map((u) =>
              escapeMarkdownV2(`• ${u.name || '(fără nume)'}${u.username ? ' @' + u.username : ''} — chat_id ${u.chatId}`),
            )
            .join('\n');
    await replyTo(botToken, chatId, `👥 *${escapeMarkdownV2('Utilizatori aprobați')}*\n\n${body}`, ACUM_KEYBOARD);
    return;
  }

  if (text === LIST_REQUESTS_COMMAND) {
    let all = [];
    try {
      all = await listAllAccess();
    } catch (err) {
      await replyTo(botToken, chatId, escapeMarkdownV2(`Eroare la citirea cererilor: ${err.message}`), ACUM_KEYBOARD);
      return;
    }
    if (all.length === 0) {
      await replyTo(botToken, chatId, escapeMarkdownV2('Nicio cerere înregistrată momentan.'), ACUM_KEYBOARD);
      return;
    }
    const pending = all.filter((r) => r.status === 'pending');
    const unpaid = all.filter((r) => r.status === 'unpaid');
    const decided = all.filter((r) => r.status === 'approved' || r.status === 'denied');
    const lines = [`📋 *${escapeMarkdownV2('Toate cererile')}*`, ''];
    if (pending.length > 0) {
      lines.push(escapeMarkdownV2(`⏳ În așteptare (${pending.length}):`));
      lines.push(...pending.map(formatAccessListLine));
      lines.push('');
    }
    // Au primit doar instructiunile de plata; fara butoane -- nu e nimic de decis inca.
    if (unpaid.length > 0) {
      lines.push(escapeMarkdownV2(`💳 Nu au trimis încă plata (${unpaid.length}):`));
      lines.push(...unpaid.map(formatAccessListLine));
      lines.push('');
    }
    if (decided.length > 0) {
      lines.push(escapeMarkdownV2(`Decise (${decided.length}):`));
      lines.push(...decided.map(formatAccessListLine));
    }
    await replyTo(botToken, chatId, lines.join('\n'), ACUM_KEYBOARD);

    // Fiecare cerere inca in asteptare e retrimisa separat, cu butoanele Aproba/Respinge --
    // altfel lista ar arata o cerere pending pe care proprietarul n-ar avea cum sa o mai
    // decida daca a ratat notificarea initiala (SET NX o trimite o singura data, la creare).
    for (const r of pending) {
      try {
        await sendTelegramMessage({ botToken, chatId }, formatAccessRequestText(r), buildApproveKeyboard(r.chatId));
      } catch (err) {
        console.error('Eroare la retrimiterea cererii pentru actiune:', err.message);
      }
    }
    return;
  }

  if (text === KEEP_COMMAND || text.startsWith(`${KEEP_COMMAND} `)) {
    const keep = new Set(rawText.slice(KEEP_COMMAND.length).trim().split(/\s+/).filter(Boolean));
    if (keep.size === 0 || [...keep].some((id) => !/^\d+$/.test(id))) {
      await replyTo(botToken, chatId, escapeMarkdownV2('Folosire: /pastreaza <chat_id> <chat_id> ... — revocă pe TOȚI ceilalți utilizatori aprobați.'), ACUM_KEYBOARD);
      return;
    }
    const approved = await listApprovedAccess();
    // Protectie la typo: un chat_id gresit ar lasa lista de pastrat incompleta si ar revoca oameni
    // care trebuiau pastrati. Daca vreun id nu e printre cei aprobati, nu revocam nimic.
    const unknown = [...keep].filter((id) => !approved.some((u) => String(u.chatId) === id));
    if (unknown.length > 0) {
      await replyTo(
        botToken,
        chatId,
        escapeMarkdownV2(`Nu am revocat nimic: chat_id necunoscut printre cei aprobați: ${unknown.join(', ')}. Verifică cu /utilizatori.`),
        ACUM_KEYBOARD,
      );
      return;
    }
    const toRevoke = approved.filter((u) => !keep.has(String(u.chatId)));
    for (const u of toRevoke) {
      await deleteAccess(u.chatId);
      await deletePerson(u.chatId);
      await clearPendingRegistration(u.chatId);
      await deleteGuestNotifyData(u.chatId);
      await deleteConsent(u.chatId);
    }
    const revoked = toRevoke.map((u) => `• ${u.name || '(fără nume)'}${u.username ? ' @' + u.username : ''} — ${u.chatId}`);
    const kept = approved.filter((u) => keep.has(String(u.chatId))).map((u) => `• ${u.name || '(fără nume)'} — ${u.chatId}`);
    await replyTo(
      botToken,
      chatId,
      [
        `🧹 *${escapeMarkdownV2(`Revocați: ${toRevoke.length}`)}*`,
        ...revoked.map((l) => escapeMarkdownV2(l)),
        '',
        `✅ *${escapeMarkdownV2(`Păstrați: ${kept.length}`)}*`,
        ...kept.map((l) => escapeMarkdownV2(l)),
      ].join('\n'),
      ACUM_KEYBOARD,
    );
    return;
  }

  if (text === REVOKE_COMMAND || text.startsWith(`${REVOKE_COMMAND} `)) {
    const targetChatId = rawText.slice(REVOKE_COMMAND.length).trim();
    if (!/^\d+$/.test(targetChatId)) {
      await replyTo(botToken, chatId, escapeMarkdownV2('Folosire: /revoca <chat_id>. Găsești chat_id în /utilizatori.'), ACUM_KEYBOARD);
      return;
    }
    // Un id gresit nu trebuie confirmat ca "revocat". Stergem oricum: datele pot supravietui cererii de acces.
    const existed = Boolean(await getAccess(targetChatId));
    await deleteAccess(targetChatId);
    await deletePerson(targetChatId);
    await clearPendingRegistration(targetChatId);
    await deleteGuestNotifyData(targetChatId);
    await deleteConsent(targetChatId);
    await replyTo(botToken, chatId, escapeMarkdownV2(
      existed
        ? `Acces revocat pentru chat_id ${targetChatId}.`
        : `chat_id ${targetChatId} nu avea acces, deci nu am revocat pe nimeni. Verifică în /utilizatori.`,
    ), ACUM_KEYBOARD);
    return;
  }

  if (TRIGGER_COMMANDS.has(text)) {
    await runOwnerLiveCheck(botToken, chatId, cfg.person, ACUM_KEYBOARD, lang, cfg.backupPerson);
  }
}
