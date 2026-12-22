// /acum: verificarea live, cu limita zilnica ASP si rate-limit per chat.

import { UNAVAILABLE_MESSAGE, replyTo, logUser } from './reply.js';
import { buildLiveReply } from '../live.js';
import { escapeMarkdownV2, buildAspBlockedMessage } from '../format.js';
import { normalizePrefs } from '../prefs.js';
import { tryAcquireRateLimit, isGlobalRateLimited, getAspBlock, setAspBlock, getPrefs } from '../userStore.js';

// Proprietarul NU are cooldown/rate-limit la /acum (scos la cererea lui, 21.11.2026): fiecare /acum
// face o verificare live (8 cereri ASP din cota zilnica a IDNP-ului lui). Doar ceilalti useri trec prin
// rate-limit-ul din Redis (userStore.js), per chat, ca sa nu se blocheze unii pe altii.

/**
 * Textul raspunsului /acum, constient de limita zilnica ASP (HTTP 429, per IDNP): cat timp
 * IDNP-ul e blocat raspunde imediat, fara nicio cerere ASP; dupa un 429 nou, salveaza
 * blocarea ca urmatoarele /acum sa nu mai loveasca ASP. Redis e best-effort aici -- daca
 * pica, verificarea live merge oricum (doar fara memoria blocarii), ca proprietarul sa nu
 * depinda de Redis pentru /acum, ca inainte.
 */
async function liveReplyText(person, chatId, backupPerson = null) {
  // `backupPerson` = ASP_IDNP_2, doar pentru proprietar (rezerva e IDNP-ul lui, cu cota proprie; invitatii
  // n-o au). Identitatea folosita: principalul, sau rezerva daca principalul e deja blocat (429 salvat).
  let primaryBlocked = null;
  let backupBlocked = null;
  try {
    primaryBlocked = await getAspBlock(person.idnp);
    if (backupPerson) backupBlocked = await getAspBlock(backupPerson.idnp);
  } catch (err) {
    console.error('Eroare la citirea blocarii ASP (Redis):', err.message);
  }
  if (primaryBlocked && (!backupPerson || backupBlocked)) {
    // Toate identitatile disponibile sunt blocate: raspundem imediat, fara nicio cerere ASP.
    const until = backupPerson
      ? new Date(Math.min(new Date(primaryBlocked).getTime(), new Date(backupBlocked).getTime()))
      : primaryBlocked;
    logUser(chatId, 'live', `result=asp_blocked until=${new Date(until).toISOString()}`);
    return buildAspBlockedMessage({ until });
  }
  const useBackupOnly = Boolean(primaryBlocked); // aici rezerva exista si nu e blocata
  const first = useBackupOnly ? backupPerson : person;
  const second = !useBackupOnly && backupPerson && !backupBlocked ? backupPerson : null;
  const via = useBackupOnly ? 'backup' : 'primary';

  // Setarile (/setari) sunt tot best-effort: daca Redis nu raspunde, /acum arata tot, ca inainte.
  let prefs = normalizePrefs(null);
  try {
    prefs = normalizePrefs(await getPrefs(chatId));
  } catch (err) {
    console.error('Eroare la citirea setarilor (Redis):', err.message);
  }
  const { message, rateLimitedUntil, backupRateLimitedUntil } = await buildLiveReply(first, { prefs, backupPerson: second });
  // Logat cu `via`: se vede ce identitate a raspuns (si daca s-a trecut pe rezerva in timpul cererii).
  const switched = Boolean(second && rateLimitedUntil);
  logUser(
    chatId,
    'live',
    (rateLimitedUntil ? `result=asp_429 until=${new Date(rateLimitedUntil).toISOString()}` : 'result=ok') +
      ` via=${switched ? 'primary->backup' : via}`,
  );
  // Fiecare blocare se salveaza pe identitatea careia ii apartine: `first` pentru rateLimitedUntil,
  // `second` (rezerva) pentru backupRateLimitedUntil.
  const saves = [
    [first, rateLimitedUntil],
    [second, backupRateLimitedUntil],
  ];
  for (const [identity, until] of saves) {
    if (!identity || !until) continue;
    try {
      await setAspBlock(identity.idnp, until);
    } catch (err) {
      console.error('Eroare la salvarea blocarii ASP (Redis):', err.message);
    }
  }
  return message;
}

export async function runOwnerLiveCheck(botToken, chatId, person, keyboard, backupPerson = null) {
  await replyTo(botToken, chatId, await liveReplyText(person, chatId, backupPerson), keyboard);
}

export async function runUserLiveCheck(botToken, chatId, person, keyboard) {
  // Blocarea ASP se verifica INAINTEA rate-limit-ului pe chat: altfel primul /acum consuma slotul
  // de 45s si urmatoarele primeau "Ai verificat recent" in loc de mesajul real cu ora deblocarii.
  // Best-effort (ca in liveReplyText): daca Redis pica, continuam cu fluxul obisnuit.
  try {
    const blockedUntil = await getAspBlock(person.idnp);
    if (blockedUntil) {
      logUser(chatId, 'live', `result=asp_blocked until=${new Date(blockedUntil).toISOString()}`);
      await replyTo(botToken, chatId, buildAspBlockedMessage({ until: blockedUntil }), keyboard);
      return;
    }
  } catch (err) {
    console.error('Eroare la citirea blocarii ASP (Redis):', err.message);
  }

  try {
    const acquired = await tryAcquireRateLimit(chatId);
    if (!acquired) {
      logUser(chatId, 'live', 'result=rate_limited_chat');
      await replyTo(botToken, chatId, escapeMarkdownV2('⏳ Ai verificat recent — mai așteaptă puțin.'), keyboard);
      return;
    }
    if (await isGlobalRateLimited()) {
      logUser(chatId, 'live', 'result=rate_limited_global');
      await replyTo(botToken, chatId, escapeMarkdownV2('🚦 Botul e aglomerat chiar acum — mai încearcă peste un minut.'), keyboard);
      return;
    }
  } catch (err) {
    console.error('Eroare la rate-limit (Redis):', err.message);
    await replyTo(botToken, chatId, UNAVAILABLE_MESSAGE, keyboard);
    return;
  }
  await replyTo(botToken, chatId, await liveReplyText(person, chatId), keyboard);
}
