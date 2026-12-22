// Webhook Telegram, gazduit pe Vercel -- raspuns aproape instant la "/acum" (spre
// deosebire de varianta cu polling pe GitHub Actions, care avea un plafon de ~5 minute).
// Telegram trimite update-ul direct aici de indata ce userul scrie botului, deci nu mai
// e nevoie de offset/state -- fiecare update e livrat o singura data, procesat pe loc.
//
// Trei categorii de chat-uri:
//   - proprietarul (cfg.telegram.chatId, din .env) -- foloseste mereu datele personale
//     din .env, comportament neschimbat de la inceput.
//   - un chat aprobat de proprietar -- si-a introdus datele (IDNP/serie/data eliberarii)
//     prin fluxul din src/registration.js; stocate criptat per chat_id in
//     src/userStore.js, NU in .env si NU alaturi de datele proprietarului.
//   - orice alt chat -- necunoscut botului pana proprietarul ii aproba manual cererea de
//     acces (buton inline Aproba/Respinge) -- vezi CLAUDE.md pentru motivul acestui pas:
//     fara el, oricine putea sa-si inregistreze IDNP-ul, facand din proprietar operator
//     de date personale pentru straini, fara control.
//
// Aici e doar intrarea (secret + rutare). Handlerele sunt in src/webhook/.

import { handleOwnerMessage } from '../src/webhook/owner.js';
import { handleGuestMessage } from '../src/webhook/guest.js';
import { handleCallbackQuery } from '../src/webhook/callbacks.js';
import { isValidSecret } from '../src/secret.js';
import { loadConfig } from '../src/config.js';
import { isPaywallEnabled } from '../src/payment.js';

export const config = { maxDuration: 30 };

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'method not allowed' });
    return;
  }

  // Telegram trimite acest header pe fiecare cerere de webhook cand secret_token e setat
  // la setWebhook -- singura protectie ca nu oricine poate declansa un fetch live doar
  // stiind URL-ul (public prin natura unui webhook).
  const secret = req.headers['x-telegram-bot-api-secret-token'];
  if (!isValidSecret(secret, process.env.TELEGRAM_WEBHOOK_SECRET)) {
    res.status(401).json({ ok: false, error: 'unauthorized' });
    return;
  }

  try {
    const cfg = loadConfig();

    const callbackQuery = req.body?.callback_query;
    if (callbackQuery) {
      await handleCallbackQuery(cfg, callbackQuery);
    } else {
      const message = req.body?.message;
      const isText = typeof message?.text === 'string';
      // Poze/documente conteaza doar de la chat-uri straine (dovada platii) -- proprietarul nu
      // trimite fisiere botului, iar un mesaj non-text de la el ramane ignorat ca inainte.
      const isProof = isPaywallEnabled() && Boolean(message?.photo || message?.document);
      if (message?.chat?.id != null && (isText || isProof)) {
        const chatId = message.chat.id;
        const rawText = (isText ? message.text : (message.caption ?? '')).trim();
        const text = rawText.toLowerCase();

        if (String(chatId) === String(cfg.telegram.chatId)) {
          if (isText) await handleOwnerMessage(cfg, rawText, text);
        } else {
          await handleGuestMessage(cfg, message, rawText, text);
        }
      }
    }
  } catch (err) {
    // Nu lasam eroarea sa propage catre Telegram ca 5xx -- ar declansa retry-uri repetate
    // ale ACELUIASI update. O logam si raspundem 200 oricum.
    console.error('Eroare in webhook:', err);
  }

  res.status(200).json({ ok: true });
}
