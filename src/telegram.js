// Client minimal Telegram Bot API -- fetch nativ, zero dependente.

import { splitMessage } from './format.js';
import { ASP_BOOKING_URL } from './config.js';
import { DEFAULT_LANG, t } from './i18n.js';

// Tastaturi persistente (reply keyboard, NU inline) atasate la mesajele trimise de bot --
// userul apasa un buton in loc sa scrie manual comanda. Textul butonului trebuie sa fie
// EXACT o comanda recunoscuta (TRIGGER_COMMANDS in src/live.js sau REGISTER_COMMAND in
// api/telegram-webhook.js) -- Telegram trimite inapoi ca mesaj text chiar eticheta
// butonului, nu un cod separat (asta e diferenta fata de un inline keyboard cu
// callback_data), deci webhook-ul o proceseaza prin acelasi flux ca orice comanda scrisa
// de mana, fara cod nou. `is_persistent` -- ramane vizibila dupa ce e apasata o data.
//
// Trei variante, alese de webhook dupa starea chat-ului -- fiecare arata DOAR comenzile
// aplicabile starii respective (proprietarul n-are ce face cu /inregistrare sau /sterge,
// datele lui vin din .env), plus /help peste tot ca iesire din confuzie:
//   ACUM_KEYBOARD       -- proprietarul botului (are mereu date, din .env)
//   REGISTERED_KEYBOARD -- alta persoana care si-a salvat deja datele
//   REGISTER_KEYBOARD   -- alta persoana necunoscuta botului
// Doar comenzile de zi cu zi; restul sunt in meniul Telegram si in /help.
const replyKeyboard = (...commands) => ({
  keyboard: [commands.map((text) => ({ text }))],
  resize_keyboard: true,
  is_persistent: true,
});

export const ACUM_KEYBOARD = replyKeyboard('/acum', '/setari', '/status', '/help');
export const REGISTERED_KEYBOARD = replyKeyboard('/acum', '/setari', '/help');
export const REGISTER_KEYBOARD = replyKeyboard('/inregistrare', '/help');

// Buton INLINE cu link direct la pagina de programare ASP -- atasat alertelor/rezumatelor cu
// date (nu si mesajelor de limita/eroare, unde n-ar ajuta). Tastatura persistenta de mai sus
// ramane in chat: un reply_markup inline pe un mesaj nu o inlocuieste.
export function bookingKeyboard(lang = DEFAULT_LANG) {
  return {
    inline_keyboard: [
      [
        { text: t(lang, 'btnBook'), url: ASP_BOOKING_URL },
        { text: t(lang, 'btnBooked'), callback_data: 'booked' },
      ],
    ],
  };
}

// Fara timeout, un singur apel agatat tinea pe loc bucla din CI sau toata rularea invitatilor.
const TELEGRAM_TIMEOUT_MS = 10_000;
const MAX_RETRY_AFTER_SECONDS = 5; // peste atat nu asteptam: webhook-ul are 30s in total

/**
 * Apel generic la Telegram Bot API -- restul functiilor din fisier sunt construite pe el.
 * O singura reincercare, doar cand Telegram a raspuns 429/5xx (mesajul sigur n-a plecat); la timeout
 * nu stim, deci nu reincercam aici. Eroarea are `status` (HTTP), ca apelantul sa deosebeasca un
 * refuz definitiv (403 = a blocat botul) de o pana trecatoare.
 */
export async function callTelegram(botToken, method, payload, retries = 1) {
  const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
  });
  if (!res.ok) {
    const body = await res.text();
    const waitSeconds = res.status === 429 ? Number(body.match(/"retry_after":\s*(\d+)/)?.[1] ?? 1) : 1;
    if (retries > 0 && (res.status === 429 || res.status >= 500) && waitSeconds <= MAX_RETRY_AFTER_SECONDS) {
      await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));
      return callTelegram(botToken, method, payload, retries - 1);
    }
    const err = new Error(`Telegram ${method} a esuat: HTTP ${res.status} — ${body}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  if (!data.ok) {
    throw new Error(`Telegram ${method}: raspuns neasteptat: ${JSON.stringify(data).slice(0, 200)}`);
  }
  return data.result;
}

/** Intoarce ultimul mesaj trimis (util cand apelantul are nevoie de message_id, ex: notificarea de aprobare). */
export async function sendTelegramMessage({ botToken, chatId }, text, replyMarkup = ACUM_KEYBOARD) {
  const chunks = splitMessage(text);
  let last;
  for (const chunk of chunks) {
    last = await callTelegram(botToken, 'sendMessage', {
      chat_id: chatId,
      text: chunk,
      parse_mode: 'MarkdownV2',
      disable_web_page_preview: true,
      reply_markup: replyMarkup,
    });
  }
  return last;
}

/**
 * Confirma apasarea unui buton inline (altfel Telegram arata "loading" pe buton pana la timeout).
 * Best-effort: e doar cosmetic, iar Telegram raspunde 400 "query is too old" daca update-ul a ajuns
 * tarziu -- fara catch, aprobarea se salva dar solicitantul nu mai era anuntat.
 */
export async function answerCallbackQuery(botToken, callbackQueryId, text) {
  try {
    await callTelegram(botToken, 'answerCallbackQuery', { callback_query_id: callbackQueryId, text });
  } catch (err) {
    console.error('Eroare la answerCallbackQuery:', err.message);
  }
}

/**
 * Editeaza un mesaj deja trimis. Fara `replyMarkup`, Telegram scoate tastatura inline a
 * mesajului (dorit la Aprobat/Respins si la confirmarea /sterge); cu el, o inlocuieste -- asa
 * se actualizeaza in loc butoanele din /setari dupa fiecare apasare.
 */
export async function editMessageText(botToken, chatId, messageId, text, replyMarkup) {
  await callTelegram(botToken, 'editMessageText', {
    chat_id: chatId,
    message_id: messageId,
    text,
    parse_mode: 'MarkdownV2',
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
}

/** Sterge un mesaj -- folosit ca sa scoatem din chat mesajele in care userul a scris IDNP/serie/data. */
export async function deleteMessage(botToken, chatId, messageId) {
  await callTelegram(botToken, 'deleteMessage', { chat_id: chatId, message_id: messageId });
}

/** Copiaza un mesaj (poza/document/text) in alt chat, fara eticheta "forwarded" -- dovada platii trimisa proprietarului. */
export async function copyMessage(botToken, toChatId, fromChatId, messageId) {
  return callTelegram(botToken, 'copyMessage', { chat_id: toChatId, from_chat_id: fromChatId, message_id: messageId });
}

/** Scoate botul dintr-un grup -- botul nu trebuie folosit decat in chat privat (vezi CLAUDE.md). */
export async function leaveChat(botToken, chatId) {
  await callTelegram(botToken, 'leaveChat', { chat_id: chatId });
}

/**
 * Long-poll "in miniatura": intoarce update-urile noi (mesaje primite de bot) de la
 * offset incoace. `timeout: 0` -- vrem raspuns imediat (short poll), nu long-polling,
 * pentru ca rulam intr-un job scurt de CI, nu intr-un proces persistent.
 */
export async function getTelegramUpdates({ botToken }, offset) {
  const url = new URL(`https://api.telegram.org/bot${botToken}/getUpdates`);
  if (offset != null) url.searchParams.set('offset', String(offset));
  url.searchParams.set('timeout', '0');
  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Telegram getUpdates a esuat: HTTP ${res.status} — ${body}`);
  }
  const data = await res.json();
  if (!data.ok || !Array.isArray(data.result)) {
    throw new Error(`Telegram getUpdates: raspuns neasteptat: ${JSON.stringify(data).slice(0, 200)}`);
  }
  return data.result;
}

/**
 * Inregistreaza lista de comenzi in meniul nativ Telegram (butonul "Menu" de langa
 * campul de text) -- apel unic, nu trebuie rulat la fiecare mesaj/deploy, doar cand se
 * schimba lista de comenzi. `scope` optional -- `{ type: 'chat', chat_id }` seteaza o
 * lista diferita doar pentru un chat anume (proprietarul vede mai putine comenzi decat
 * restul lumii, vezi scripts/set-commands.mjs). `languageCode` optional -- lista pentru cei cu Telegram
 * in limba respectiva.
 */
export async function setMyCommands(botToken, commands, scope, languageCode) {
  await callTelegram(botToken, 'setMyCommands', {
    commands,
    ...(scope ? { scope } : {}),
    ...(languageCode ? { language_code: languageCode } : {}),
  });
}
