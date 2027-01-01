// Butoanele inline: stergere, acord, aprobare.

import { chatLang, replyTo, logUser, displayIdentity } from './reply.js';
import { handlePrefCallback, handleBookedCallback, handleLanguageCallback } from './settings.js';
import { answerCallbackQuery, editMessageText, REGISTERED_KEYBOARD, REGISTER_KEYBOARD } from '../telegram.js';
import { tm } from '../format.js';
import { t } from '../i18n.js';
import { CONSENT_VERSION } from '../consent.js';
import {
  startRegistrationPrompt,
  formatAccessRequestText,
  buildAccessDecisionLine,
  buildAccessDecisionMessage,
} from '../registration.js';
import {
  getPerson,
  deletePerson,
  setPendingRegistration,
  clearPendingRegistration,
  getAccess,
  setAccessStatus,
  setAccessIdentity,
  deleteGuestNotifyData,
  setConsent,
  deleteConsent,
} from '../userStore.js';

/**
 * Confirmarea /sterge (`del:yes` / `del:no`). Permisa oricui, fara aprobare -- dreptul de a-si
 * sterge datele nu trebuie sa astepte pe nimeni; si doar pe `cq.from.id`, ca la setari.
 */
async function handleDeleteCallback(cfg, cq, choice) {
  const { botToken } = cfg.telegram;
  const fromId = cq.from?.id;
  if (fromId == null) {
    await answerCallbackQuery(botToken, cq.id, '');
    return;
  }

  const lang = await chatLang(fromId, cq.from);
  // Confirmarea ia locul intrebarii; daca editarea nu merge, o trimitem separat.
  const finish = async (text, keyboard) => {
    await answerCallbackQuery(botToken, cq.id, '');
    try {
      await editMessageText(botToken, cq.message.chat.id, cq.message.message_id, text);
    } catch (err) {
      console.error('Eroare la editarea confirmarii /sterge:', err.message);
      await replyTo(botToken, fromId, text, keyboard);
    }
  };

  if (choice !== 'yes') {
    await finish(tm(lang, 'cancelled'), REGISTERED_KEYBOARD);
    return;
  }

  await deletePerson(fromId);
  await clearPendingRegistration(fromId);
  await deleteGuestNotifyData(fromId);
  await deleteConsent(fromId); // stergerea datelor = retragerea acordului
  await setAccessIdentity(fromId, null); // numele afisat, tot in aviz; accesul ramane
  await finish(tm(lang, 'deleteDone'), REGISTER_KEYBOARD);
}

/**
 * Butoanele avizului de confidentialitate (`consent:yes|no`). Ca `pref:`/`del:`, actioneaza doar
 * pe `cq.from.id` (identitatea confirmata de Telegram) si doar pentru un chat cu acces aprobat.
 * Dupa "da": porneste inregistrarea, sau, daca are deja date salvate (acord reinnoit), doar confirma.
 */
async function handleConsentCallback(cfg, cq, choice) {
  const { botToken } = cfg.telegram;
  const fromId = cq.from?.id;
  if (fromId == null) {
    await answerCallbackQuery(botToken, cq.id, '');
    return;
  }
  const lang = await chatLang(fromId, cq.from);
  if ((await getAccess(fromId))?.status !== 'approved') {
    await answerCallbackQuery(botToken, cq.id, t(lang, 'toastNoAccess'));
    return;
  }

  const editResult = async (text) => {
    if (cq.message?.chat?.id == null || cq.message?.message_id == null) return;
    try {
      await editMessageText(botToken, cq.message.chat.id, cq.message.message_id, text);
    } catch (err) {
      console.error('Eroare la editarea mesajului de acord:', err.message);
    }
  };

  if (choice !== 'yes') {
    logUser(fromId, 'consent', 'choice=no');
    await answerCallbackQuery(botToken, cq.id, '');
    await editResult(tm(lang, 'consentDeclined'));
    return;
  }

  await setConsent(fromId, CONSENT_VERSION);
  // Numele se sterge la /sterge; la un acord nou il punem la loc, ca proprietarul sa stie cine e.
  await setAccessIdentity(fromId, displayIdentity(cq.from));
  logUser(fromId, 'consent', `choice=yes version=${CONSENT_VERSION}`);
  await answerCallbackQuery(botToken, cq.id, '');
  await editResult(tm(lang, 'consentGiven'));

  if (await getPerson(fromId)) {
    await replyTo(botToken, fromId, '/acum · /setari', REGISTERED_KEYBOARD);
    return;
  }
  const { pending: newPending, reply } = startRegistrationPrompt(lang);
  await setPendingRegistration(fromId, newPending);
  await replyTo(botToken, fromId, reply, REGISTER_KEYBOARD);
}

export async function handleCallbackQuery(cfg, cq) {
  const { botToken, chatId: ownerId } = cfg.telegram;

  const data = String(cq.data || '');
  logUser(cq.from?.id, 'callback', `data=${data}`);
  if (data === 'booked') {
    await handleBookedCallback(cfg, cq);
    return;
  }
  if (data.startsWith('pref:')) {
    await handlePrefCallback(cfg, cq, data.slice('pref:'.length));
    return;
  }
  if (data.startsWith('lang:')) {
    await handleLanguageCallback(cfg, cq, data.slice('lang:'.length));
    return;
  }
  if (data.startsWith('del:')) {
    await handleDeleteCallback(cfg, cq, data.slice('del:'.length));
    return;
  }
  if (data.startsWith('consent:')) {
    await handleConsentCallback(cfg, cq, data.slice('consent:'.length));
    return;
  }

  if (String(cq.from?.id) !== String(ownerId)) {
    // Cineva a apasat un buton dar nu e proprietarul -- nu avem incredere orbeste in
    // continutul payload-ului, doar in identitatea confirmata de Telegram (`from.id`).
    await answerCallbackQuery(botToken, cq.id, t(await chatLang(cq.from?.id, cq.from), 'toastNoAccess'));
    return;
  }

  const [action, targetChatId] = String(cq.data || '').split(':');
  if (action !== 'approve' && action !== 'deny') {
    await answerCallbackQuery(botToken, cq.id, '');
    return;
  }

  const status = action === 'approve' ? 'approved' : 'denied';
  const existing = await getAccess(targetChatId);
  await setAccessStatus(targetChatId, status);
  await answerCallbackQuery(botToken, cq.id, status === 'approved' ? 'Aprobat.' : 'Respins.');

  if (cq.message?.chat?.id != null && cq.message?.message_id != null) {
    const updatedText = `${formatAccessRequestText({
      chatId: targetChatId,
      name: existing?.name,
      username: existing?.username,
    })}\n\n${buildAccessDecisionLine(status)}`;
    try {
      await editMessageText(botToken, cq.message.chat.id, cq.message.message_id, updatedText);
    } catch (err) {
      console.error('Eroare la editarea mesajului de cerere:', err.message);
    }
  }

  try {
    await replyTo(botToken, targetChatId, buildAccessDecisionMessage(status, await chatLang(targetChatId)), REGISTER_KEYBOARD);
  } catch (err) {
    console.error('Eroare la notificarea solicitantului:', err.message);
  }
}
