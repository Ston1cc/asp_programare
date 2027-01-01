// Ajutoare comune pentru handlerele webhook-ului: raspuns, log, tastaturi.

import { TRIGGER_COMMANDS } from '../live.js';
import { sendTelegramMessage, REGISTERED_KEYBOARD, REGISTER_KEYBOARD } from '../telegram.js';
import { DEFAULT_LANG, LANGUAGE_COMMANDS, detectLang } from '../i18n.js';
import { SETTINGS_COMMAND } from '../prefs.js';
import { PAID_COMMAND } from '../payment.js';
import { PRIVACY_COMMAND } from '../consent.js';
import { REGISTER_COMMANDS, DELETE_COMMAND, HELP_COMMAND, NOTIFY_COMMAND } from '../registration.js';
import { getLang, getPerson, setLangIfNew } from '../userStore.js';

/** Limba aleasa de un chat. Fara `from` (proprietarul) sau daca Redis pica: romana / limba din Telegram. */
export async function chatLang(chatId, from = null) {
  const fallback = from ? detectLang(from.language_code) : DEFAULT_LANG;
  try {
    return (await getLang(chatId)) ?? fallback;
  } catch (err) {
    console.error('Eroare la citirea limbii (Redis):', err.message);
    return fallback;
  }
}

/**
 * Ca `chatLang`, dar la primul mesaj al unui invitat salveaza limba detectata: alertele automate nu au
 * un `from` din care s-o afle. `isNew` = merita sa-i aratam o data butoanele de limba.
 */
export async function guestLang(chatId, from) {
  const lang = await chatLang(chatId, from);
  try {
    return { lang, isNew: await setLangIfNew(chatId, lang) };
  } catch (err) {
    console.error('Eroare la salvarea limbii (Redis):', err.message);
    return { lang, isNew: false };
  }
}

export async function replyTo(botToken, chatId, text, keyboard) {
  await sendTelegramMessage({ botToken, chatId }, text, keyboard);
}

/**
 * Un rand de log per eveniment al unui user, cautabil dupa chat_id in logurile Vercel
 * (ex. `chat=1889741580`). NU loga niciodata textul mesajului: in pasii de inregistrare
 * contine IDNP/serie/data. Doar eticheta comenzii, starea accesului si rezultatul.
 */
export function logUser(chatId, event, detail = '') {
  console.log(`[user] chat=${chatId} ${event}${detail ? ` ${detail}` : ''}`);
}

/** Numele si username-ul afisate proprietarului, din `from`-ul Telegram. */
export function displayIdentity(from) {
  return {
    name: [from?.first_name, from?.last_name].filter(Boolean).join(' ') || null,
    username: from?.username || null,
  };
}

const KNOWN_COMMANDS = new Set([
  ...TRIGGER_COMMANDS,
  ...REGISTER_COMMANDS,
  HELP_COMMAND,
  DELETE_COMMAND,
  NOTIFY_COMMAND,
  SETTINGS_COMMAND,
  PRIVACY_COMMAND,
  PAID_COMMAND,
  ...LANGUAGE_COMMANDS,
]);

/** Eticheta sigura de logat pentru un mesaj: comanda cunoscuta, `/?` pentru alta comanda, `text` pentru rest. */
export function commandLabel(text) {
  if (KNOWN_COMMANDS.has(text)) return text;
  return text.startsWith('/') ? '/?' : 'text';
}

/** Tastatura Aproba/Respinge atasata unei cereri de acces -- refolosita atat la notificarea initiala (handleGuestMessage) cat si la retrimiterea din /cereri pentru cereri ratate. */
export function buildApproveKeyboard(targetChatId) {
  return {
    inline_keyboard: [
      [
        { text: '✅ Aprobă', callback_data: `approve:${targetChatId}` },
        { text: '❌ Respinge', callback_data: `deny:${targetChatId}` },
      ],
    ],
  };
}

/** Tastatura persistenta potrivita unui chat de invitat (inregistrat sau nu). */
export async function guestKeyboardFor(chatId) {
  try {
    return (await getPerson(chatId)) ? REGISTERED_KEYBOARD : REGISTER_KEYBOARD;
  } catch {
    return REGISTER_KEYBOARD;
  }
}
