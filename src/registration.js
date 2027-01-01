// Flux conversational (3 pasi) prin care o persoana ALTA decat proprietarul botului isi
// introduce propriile date (IDNP, serie+numar buletin, data eliberarii) ca sa poata
// interoga ASP in numele ei. Starea intre pasi vine din/pleaca in src/userStore.js
// (`pending:<chatId>`) -- webhook-ul e stateless intre invocari, deci starea NU poate
// trai doar in memorie.
//
// Escaparea textului urmeaza exact conventia din format.js (vezi CLAUDE.md): fiecare
// fragment de text simplu trece prin escapeMarkdownV2 INAINTE de a fi impachetat in
// caractere de markup literale (`*`) -- niciodata backslash-uri scrise de mana.

import { escapeMarkdownV2, tm } from './format.js';
import { DEFAULT_LANG, t } from './i18n.js';
import { isPaywallEnabled } from './payment.js';

export const REGISTER_COMMANDS = new Set(['/inregistrare', '/start']);
export const DELETE_COMMAND = '/sterge';
export const HELP_COMMAND = '/help';
export const LIST_USERS_COMMAND = '/utilizatori';
export const REVOKE_COMMAND = '/revoca';
// Doar proprietar: `/pastreaza <chat_id> <chat_id>...` revoca TOTI ceilalti utilizatori aprobati.
export const KEEP_COMMAND = '/pastreaza';
export const LIST_REQUESTS_COMMAND = '/cereri';
export const NOTIFY_COMMAND = '/notificari';
export const STATUS_COMMAND = '/status';
export const STATS_COMMAND = '/statistici';

// /sterge cere confirmare: e un buton din tastatura, un tap gresit nu trebuie sa stearga datele.
export function deleteConfirmKeyboard(lang = DEFAULT_LANG) {
  return {
    inline_keyboard: [
      [
        { text: t(lang, 'btnDeleteYes'), callback_data: 'del:yes' },
        { text: t(lang, 'btnDeleteNo'), callback_data: 'del:no' },
      ],
    ],
  };
}

// Cifra de control IDNP: ponderi 7,3,1 repetate pe primele 12 cifre, suma mod 10 trebuie
// sa egaleze cifra 13. Filtreaza typo-uri (cifre transpuse etc.) inainte sa ajunga la ASP.
function idnpChecksumValid(digits) {
  const weights = [7, 3, 1];
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(digits[i]) * weights[i % 3];
  }
  return sum % 10 === Number(digits[12]);
}

function validateIdnp(text) {
  const v = text.trim();
  return /^\d{13}$/.test(v) && idnpChecksumValid(v) ? v : null;
}

// Literele chirilice care arata ca unele latine: cine scrie cu tastatura rusa nu vede diferenta.
const LOOKALIKES = { А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X' };

function validateSeria(text) {
  const v = text.trim().toUpperCase().replace(/\s+/g, '').replace(/[А-Я]/g, (ch) => LOOKALIKES[ch] ?? ch);
  return /^[A-Z0-9]{6,12}$/.test(v) ? v : null;
}

// Accepta "DD.MM.YYYY" sau "YYYY-MM-DD" -- formatul pe care oamenii il scriu de pe
// buletin vs formatul ISO cerut de loadConfig/asp.js.
function parseIssueDate(text) {
  const v = text.trim();
  let year, month, day;
  const iso = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const human = v.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (iso) {
    [, year, month, day] = iso;
  } else if (human) {
    [, day, month, year] = human;
  } else {
    return null;
  }
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  const date = new Date(Date.UTC(y, m - 1, d));
  const valid =
    date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d && y >= 1990 && y <= 2100;
  if (!valid) return null;
  return `${year}-${month}-${day}T00:00:00`;
}

export function startRegistrationPrompt(lang = DEFAULT_LANG) {
  return {
    pending: { step: 'idnp' },
    reply: `*${tm(lang, 'askIdnp')}*\n${tm(lang, 'registerScrub')}`,
  };
}

/**
 * Avanseaza un pas din inregistrare. `pending` = starea curenta ({ step, ...raspunsuri
 * anterioare }), `text` = mesajul brut trimis de user pentru pasul curent.
 * Intoarce { reply, pending } daca mai sunt pasi, { reply, person } daca s-a terminat
 * (gata de salvat), sau { reply, cancelled: true } daca userul a scris o comanda in loc
 * de raspunsul asteptat (altfel ar fi validata gresit ca "IDNP invalid" etc. -- vezi
 * CLAUDE.md, problema semnalata la audit).
 */
export function advanceRegistration(pending, text, lang = DEFAULT_LANG) {
  if (text.trim().startsWith('/')) return { reply: tm(lang, 'cancelled'), cancelled: true };

  const ask = (key) => `*${tm(lang, key)}*`;
  const retry = (errorKey, askKey) => ({ reply: `${tm(lang, errorKey)}\n${ask(askKey)}`, pending });

  if (pending.step === 'idnp') {
    const idnp = validateIdnp(text);
    if (!idnp) return retry('badIdnp', 'askIdnp');
    return { reply: ask('askSeria'), pending: { step: 'seria', idnp } };
  }

  if (pending.step === 'seria') {
    const seria = validateSeria(text);
    if (!seria) return retry('badSeria', 'askSeria');
    return { reply: ask('askDate'), pending: { ...pending, step: 'dataEliberarii', seria } };
  }

  if (pending.step === 'dataEliberarii') {
    const issueDate = parseIssueDate(text);
    if (!issueDate) return retry('badIssueDate', 'askDate');
    return {
      reply: tm(lang, 'registerDone'),
      person: { idnp: pending.idnp, seriaAndNumber: pending.seria, issueDate },
    };
  }

  // Stare neasteptata (nu ar trebui sa se intample) -- repornim inregistrarea curat.
  return startRegistrationPrompt(lang);
}

// --- Acces: mesajele pentru fluxul de aprobare manuala de catre proprietar -----------
//
// Orice chat strain trebuie aprobat explicit de proprietar INAINTE sa i se ceara IDNP-ul
// -- vezi CLAUDE.md. Aceste functii construiesc doar textul; starea (`access:<chatId>`
// in Redis) e gestionata in userStore.js, orchestrarea in api/telegram-webhook.js.
// Mesajele catre proprietar sunt doar in romana.

/** Mesajul trimis PROPRIETARULUI cand apare o cerere noua, cu butoane Aproba/Respinge atasate separat. */
export function formatAccessRequestText({ chatId, name, username, proof }) {
  const label = username ? `${name || '(fără nume)'} (@${username})` : name || `chat ${chatId}`;
  const paywall = isPaywallEnabled();
  const lines = [
    paywall ? `💳 *${escapeMarkdownV2('Plată de verificat')}*` : `🔔 *${escapeMarkdownV2('Cerere nouă de acces la bot')}*`,
    '',
    escapeMarkdownV2(label),
    escapeMarkdownV2(`chat_id: ${chatId}`),
  ];
  // `proof` doar la notificarea initiala (dupa aprobare/respingere mesajul e re-randat fara el).
  if (proof === 'file') lines.push('', escapeMarkdownV2('Dovada plății e mesajul de mai sus.'));
  if (proof === 'claim') lines.push('', escapeMarkdownV2('A scris /platit, fără dovadă — verifică în contul tău.'));
  return lines.join('\n');
}

/** Un rand compact per cerere, pentru /cereri -- include statusul, spre deosebire de formatAccessRequestText (doar pentru cererea noua, inca fara status decis). */
export function formatAccessListLine(record) {
  const emoji = record.status === 'approved' ? '✅' : record.status === 'denied' ? '❌' : record.status === 'unpaid' ? '💳' : '⏳';
  const label = record.username ? `${record.name || '(fără nume)'} (@${record.username})` : record.name || `chat ${record.chatId}`;
  const when = record.requestedAt ? record.requestedAt.slice(0, 16).replace('T', ' ') : '?';
  return escapeMarkdownV2(`${emoji} ${label} — chat_id ${record.chatId} — cerut ${when}`);
}

/** Randul adaugat la mesajul de mai sus dupa ce proprietarul a decis (edit in Telegram). */
export function buildAccessDecisionLine(status) {
  return status === 'approved' ? `✅ ${escapeMarkdownV2('Aprobat')}` : `❌ ${escapeMarkdownV2('Respins')}`;
}

/** Mesajul trimis SOLICITANTULUI dupa decizia proprietarului, in limba lui. */
export function buildAccessDecisionMessage(status, lang = DEFAULT_LANG) {
  if (status === 'approved') return tm(lang, 'accessApproved');
  return tm(lang, isPaywallEnabled() ? 'payDenied' : 'accessDenied');
}

/**
 * Mesajul pentru /help -- adaptat starii chat-ului, ca sa nu listeze comenzi care nu se
 * aplica (proprietarul n-are ce face cu /inregistrare sau /sterge, datele lui vin din
 * .env, nu din Redis).
 */
export function buildHelpMessage({ isOwner, hasPerson, needsApproval, lang = DEFAULT_LANG }) {
  const cmd = (name, key) => `${name} · ${t(lang, key)}`;
  const lines = [];
  if (isOwner || hasPerson) lines.push(cmd('/acum', 'helpNow'), cmd('/setari', 'helpSettings'));
  if (isOwner) {
    lines.push(
      cmd('/limba', 'helpLanguage'),
      '',
      '/status · /statistici',
      '/cereri · /utilizatori',
      '/revoca <chat_id>',
      '/pastreaza <chat_id> ... (revocă restul)',
    );
  } else {
    if (hasPerson) lines.push(cmd('/notificari', 'helpNotify'), cmd('/sterge', 'helpDelete'));
    // Nu aratam /inregistrare inainte de aprobare: comanda doar ar reaminti cererea de acces.
    else if (needsApproval) lines.push(t(lang, 'helpNeedsApproval'));
    else lines.push(cmd('/inregistrare', 'helpRegister'));
    lines.push(cmd('/confidentialitate', 'helpPrivacy'), cmd('/limba', 'helpLanguage'));
  }
  return escapeMarkdownV2(lines.join('\n'));
}
