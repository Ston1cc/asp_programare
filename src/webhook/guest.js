// Orice alt chat: cerere de acces, plata, acord, inregistrare si comenzile invitatilor.

import {
  UNAVAILABLE_MESSAGE,
  replyTo,
  logUser,
  commandLabel,
  buildApproveKeyboard,
  guestKeyboardFor,
  displayIdentity,
} from './reply.js';
import { runUserLiveCheck } from './live-check.js';
import { sendSettings, PREF_DATE_STEPS, handlePrefDate } from './settings.js';
import { TRIGGER_COMMANDS } from '../live.js';
import {
  sendTelegramMessage,
  deleteMessage,
  leaveChat,
  copyMessage,
  REGISTERED_KEYBOARD,
  REGISTER_KEYBOARD,
} from '../telegram.js';
import { escapeMarkdownV2 } from '../format.js';
import { SETTINGS_COMMAND } from '../prefs.js';
import {
  PAID_COMMAND,
  isPaywallEnabled,
  buildPaymentInstructionsMessage,
  PAYMENT_PROOF_RECEIVED_MESSAGE,
  PAYMENT_PENDING_MESSAGE,
  PAYMENT_DENIED_MESSAGE,
} from '../payment.js';
import {
  PRIVACY_COMMAND,
  hasValidConsent,
  buildPrivacyText,
  buildConsentPrompt,
  CONSENT_KEYBOARD,
} from '../consent.js';
import {
  REGISTER_COMMANDS,
  DELETE_COMMAND,
  DELETE_CONFIRM_PROMPT,
  DELETE_CONFIRM_KEYBOARD,
  HELP_COMMAND,
  NOTIFY_COMMAND,
  NOTIFY_ON_MESSAGE,
  NOTIFY_OFF_MESSAGE,
  NOTIFY_NEEDS_REGISTRATION_MESSAGE,
  startRegistrationPrompt,
  advanceRegistration,
  buildHelpMessage,
  ACCESS_PENDING_MESSAGE,
  ACCESS_DENIED_MESSAGE,
  ACCESS_REQUESTED_MESSAGE,
  formatAccessRequestText,
} from '../registration.js';
import {
  getPerson,
  setPerson,
  getPendingRegistration,
  setPendingRegistration,
  clearPendingRegistration,
  getAccess,
  requestAccessIfNew,
  setAccessStatus,
  isNotifyEnabled,
  setNotifyEnabled,
  getConsent,
} from '../userStore.js';

// 13 cifre (IDNP) sau litere + cifre (seria buletinului).
const LOOKS_PERSONAL = /^(\d{13}|[a-z]{1,2}\d{6,9})$/i;

/** Sterge din chat mesajul in care userul si-a scris datele. Best-effort. */
async function scrubMessage(botToken, chatId, messageId) {
  try {
    await deleteMessage(botToken, chatId, messageId);
  } catch (err) {
    console.error('Eroare la stergerea mesajului cu date:', err.message);
  }
}

/**
 * Chat fara acces aprobat, cand plata e activa (src/payment.js). Un chat nou primeste doar
 * instructiunile de plata si NU il notificam pe proprietar; abia cand userul trimite dovada
 * (poza/document) sau scrie /platit, cererea devine `pending` si proprietarul primeste dovada
 * + butoanele Aproba/Respinge. Un chat respins (plata neconfirmata) poate retrimite dovada.
 */
async function handleUnpaidGuest(cfg, message, text, access) {
  const { botToken, chatId: ownerId } = cfg.telegram;
  const chatId = message.chat.id;

  if (access?.status === 'pending') {
    await replyTo(botToken, chatId, PAYMENT_PENDING_MESSAGE, REGISTER_KEYBOARD);
    return;
  }

  const meta = { chatId: String(chatId), ...displayIdentity(message.from) };

  if (!access) {
    try {
      await requestAccessIfNew(chatId, meta, 'unpaid');
    } catch (err) {
      console.error('Eroare la crearea cererii de acces:', err.message);
      await replyTo(botToken, chatId, UNAVAILABLE_MESSAGE, REGISTER_KEYBOARD);
      return;
    }
    await replyTo(botToken, chatId, buildPaymentInstructionsMessage(), REGISTER_KEYBOARD);
    return;
  }

  // `unpaid` sau `denied`.
  const hasFile = Boolean(message.photo || message.document);
  if (!hasFile && text !== PAID_COMMAND) {
    if (access.status === 'denied') await replyTo(botToken, chatId, PAYMENT_DENIED_MESSAGE, REGISTER_KEYBOARD);
    await replyTo(botToken, chatId, buildPaymentInstructionsMessage(), REGISTER_KEYBOARD);
    return;
  }

  try {
    await setAccessStatus(chatId, 'pending');
  } catch (err) {
    console.error('Eroare la marcarea platii:', err.message);
    await replyTo(botToken, chatId, UNAVAILABLE_MESSAGE, REGISTER_KEYBOARD);
    return;
  }
  logUser(chatId, 'payment_submitted', `proof=${hasFile ? 'file' : 'claim'}`);
  try {
    if (hasFile) await copyMessage(botToken, ownerId, chatId, message.message_id);
    await sendTelegramMessage(
      { botToken, chatId: ownerId },
      formatAccessRequestText({ ...meta, proof: hasFile ? 'file' : 'claim' }),
      buildApproveKeyboard(chatId),
    );
  } catch (err) {
    // Userul e deja `pending`: proprietarul o regaseste cu butoane in /cereri.
    console.error('Eroare la notificarea proprietarului:', err.message);
  }
  await replyTo(botToken, chatId, PAYMENT_PROOF_RECEIVED_MESSAGE, REGISTER_KEYBOARD);
}

export async function handleGuestMessage(cfg, message, rawText, text) {
  const { botToken, chatId: ownerId } = cfg.telegram;
  const chatId = message.chat.id;

  // Botul nu trebuie folosit in grupuri -- oricine din grup ar vedea IDNP-ul scris de
  // altcineva si ar putea rula /acum sau /sterge pe datele lui. Iese imediat, inaintea
  // oricarei alte procesari.
  if (message.chat.type !== 'private') {
    logUser(chatId, 'left_group', `type=${message.chat.type}`);
    try {
      await leaveChat(botToken, chatId);
    } catch (err) {
      console.error('Eroare la leaveChat:', err.message);
    }
    return;
  }

  // /help si /sterge raman disponibile oricui, indiferent de starea de acces -- iesirea
  // din confuzie, respectiv dreptul de a-si sterge datele, nu trebuie sa astepte aprobare.
  if (text === HELP_COMMAND) {
    let hasPerson = false;
    let needsApproval = true;
    try {
      const [person, accessForHelp] = await Promise.all([getPerson(chatId), getAccess(chatId)]);
      hasPerson = Boolean(person);
      needsApproval = accessForHelp?.status !== 'approved';
    } catch (err) {
      // Best-effort -- /help trebuie sa raspunda si daca Redis e jos, presupunem
      // varianta cea mai restrictiva (mai sigura: nu promite butoane care n-ar functiona).
      console.error('Eroare la citirea starii pentru /help:', err.message);
    }
    const keyboard = hasPerson ? REGISTERED_KEYBOARD : REGISTER_KEYBOARD;
    await replyTo(botToken, chatId, buildHelpMessage({ isOwner: false, hasPerson, needsApproval }), keyboard);
    return;
  }

  // Avizul de confidentialitate se poate citi oricand, fara acces si fara acord.
  if (text === PRIVACY_COMMAND) {
    await replyTo(botToken, chatId, buildPrivacyText(), await guestKeyboardFor(chatId));
    return;
  }

  // /sterge nu mai sterge direct: e un buton din tastatura, un tap gresit n-ar trebui sa
  // distruga datele. Stergerea reala se face in handleDeleteCallback, dupa confirmare.
  if (text === DELETE_COMMAND) {
    await replyTo(botToken, chatId, DELETE_CONFIRM_PROMPT, DELETE_CONFIRM_KEYBOARD);
    return;
  }

  // Date scrise in afara unui pas de inregistrare (pasul a expirat dupa 10 min, sau inca fara acces):
  // nu trebuie sa ramana in istoricul chat-ului doar pentru ca nu le asteptam.
  const scrubbed = typeof message.text === 'string' && LOOKS_PERSONAL.test(rawText.replace(/\s+/g, ''));
  if (scrubbed) await scrubMessage(botToken, chatId, message.message_id);

  let access;
  try {
    access = await getAccess(chatId);
  } catch (err) {
    console.error('Eroare la citirea accesului:', err.message);
    await replyTo(botToken, chatId, UNAVAILABLE_MESSAGE, REGISTER_KEYBOARD);
    return;
  }

  logUser(chatId, 'msg', `cmd=${commandLabel(text)} access=${access?.status ?? 'none'}`);

  if (access?.status !== 'approved') {
    if (isPaywallEnabled()) {
      await handleUnpaidGuest(cfg, message, text, access);
      return;
    }
    if (access?.status === 'denied') {
      await replyTo(botToken, chatId, ACCESS_DENIED_MESSAGE, REGISTER_KEYBOARD);
      return;
    }
    if (access?.status === 'pending') {
      await replyTo(botToken, chatId, ACCESS_PENDING_MESSAGE, REGISTER_KEYBOARD);
      return;
    }

    // Nicio cerere inca -- o cream o singura data (SET NX in userStore), ca un strain sa
    // nu poata bombarda proprietarul cu notificari repetate doar retrimitand mesajul.
    const meta = { chatId: String(chatId), ...displayIdentity(message.from) };
    let created = false;
    try {
      created = await requestAccessIfNew(chatId, meta);
    } catch (err) {
      console.error('Eroare la crearea cererii de acces:', err.message);
      await replyTo(botToken, chatId, UNAVAILABLE_MESSAGE, REGISTER_KEYBOARD);
      return;
    }
    if (created) {
      try {
        await sendTelegramMessage({ botToken, chatId: ownerId }, formatAccessRequestText(meta), buildApproveKeyboard(chatId));
      } catch (err) {
        console.error('Eroare la notificarea proprietarului:', err.message);
      }
    }
    await replyTo(botToken, chatId, ACCESS_REQUESTED_MESSAGE, REGISTER_KEYBOARD);
    return;
  }

  // Poze/documente nu inseamna nimic pentru un chat aprobat (doar dovada platii conta, mai sus):
  // fara asta, o poza trimisa in mijlocul inregistrarii ar fi validata ca IDNP gresit.
  if (typeof message.text !== 'string') {
    logUser(chatId, 'ignored', 'cmd=non_text');
    return;
  }

  // Poarta de acord: nicio prelucrare (inregistrare, setari, verificari) fara acordul pentru
  // versiunea curenta a avizului. Retras prin /sterge, cerut din nou la urmatorul mesaj.
  let consent = null;
  try {
    consent = await getConsent(chatId);
  } catch (err) {
    console.error('Eroare la citirea acordului:', err.message);
    await replyTo(botToken, chatId, UNAVAILABLE_MESSAGE, REGISTER_KEYBOARD);
    return;
  }
  if (!hasValidConsent(consent)) {
    logUser(chatId, 'consent_prompt');
    await replyTo(botToken, chatId, buildConsentPrompt(), CONSENT_KEYBOARD);
    return;
  }

  // Inaintea starii `pending`: ca /help, nu trebuie inghitit de validarea unui pas.
  if (text === NOTIFY_COMMAND) {
    const person = await getPerson(chatId);
    if (!person) {
      await replyTo(botToken, chatId, NOTIFY_NEEDS_REGISTRATION_MESSAGE, REGISTER_KEYBOARD);
      return;
    }
    const nowEnabled = !(await isNotifyEnabled(chatId));
    await setNotifyEnabled(chatId, nowEnabled);
    await replyTo(botToken, chatId, nowEnabled ? NOTIFY_ON_MESSAGE : NOTIFY_OFF_MESSAGE, REGISTERED_KEYBOARD);
    return;
  }

  if (text === SETTINGS_COMMAND) {
    await sendSettings(botToken, chatId, await guestKeyboardFor(chatId));
    return;
  }

  // De aici incolo: acces aprobat -- comportamentul de dinainte de audit-ul de securitate.
  let pending = await getPendingRegistration(chatId);
  if (pending) logUser(chatId, 'pending', `step=${pending.step ?? 'registration'}`);
  // "Pana la" din /setari foloseste aceeasi cheie `pending`, dar NU e un pas de inregistrare --
  // il tratam separat, altfel ar fi validat ca IDNP. O comanda scrisa in loc de raspuns anuleaza
  // cererea (handlePrefDate intoarce false) si trece mai departe ca o comanda obisnuita.
  if ((pending?.step ?? '') in PREF_DATE_STEPS) {
    const person = await getPerson(chatId);
    if (await handlePrefDate(botToken, chatId, pending.step, rawText, person ? REGISTERED_KEYBOARD : REGISTER_KEYBOARD)) return;
    pending = null;
  }
  if (pending) {
    const result = advanceRegistration(pending, rawText);
    if (result.cancelled) {
      await clearPendingRegistration(chatId);
      await replyTo(botToken, chatId, result.reply, REGISTER_KEYBOARD);
      return;
    }
    // rawText a fost o incercare (valida sau nu) de IDNP/serie/data -- stergem mesajul
    // userului indiferent de rezultat, ca datele scrise sa nu ramana la vedere in
    // istoricul chat-ului.
    if (!scrubbed) await scrubMessage(botToken, chatId, message.message_id);
    if (result.person) {
      await setPerson(chatId, result.person);
      await clearPendingRegistration(chatId);
      await replyTo(botToken, chatId, result.reply, REGISTERED_KEYBOARD);
    } else {
      await setPendingRegistration(chatId, result.pending);
      await replyTo(botToken, chatId, result.reply, REGISTER_KEYBOARD);
    }
    return;
  }

  if (REGISTER_COMMANDS.has(text)) {
    const { pending: newPending, reply } = startRegistrationPrompt();
    await setPendingRegistration(chatId, newPending);
    await replyTo(botToken, chatId, reply, REGISTER_KEYBOARD);
    return;
  }

  if (TRIGGER_COMMANDS.has(text)) {
    const person = await getPerson(chatId);
    if (person) {
      await runUserLiveCheck(botToken, chatId, person, REGISTERED_KEYBOARD);
    } else {
      const { pending: newPending, reply } = startRegistrationPrompt();
      await setPendingRegistration(chatId, newPending);
      await replyTo(botToken, chatId, reply, REGISTER_KEYBOARD);
    }
    return;
  }

  if (scrubbed) {
    logUser(chatId, 'scrubbed');
    await replyTo(
      botToken,
      chatId,
      escapeMarkdownV2(
        'Am șters mesajul, pentru că părea să conțină date personale. Nu era nicio înregistrare în curs (expiră după 10 minute). Scrie /inregistrare ca să începi din nou.',
      ),
      await guestKeyboardFor(chatId),
    );
    return;
  }

  // Acces aprobat, fara pas in curs si nicio comanda cunoscuta (ex. text liber): botul nu
  // raspunde nimic. Logat explicit, ca "nu primesc nimic" sa se poata verifica in loguri.
  logUser(chatId, 'ignored', `cmd=${commandLabel(text)}`);
}
