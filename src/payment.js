// Acces cu plata (manuala, o singura data). Activ DOAR daca PAYMENT_INSTRUCTIONS e setat in
// mediu -- fara el, botul se comporta exact ca inainte (aprobare manuala, fara plata), deci
// putem deploya codul fara sa pornim plata pana cand totul e pregatit.
//
// Fluxul: un chat nou primeste instructiunile de plata (access status `unpaid`, proprietarul NU
// e notificat inca) -> userul trimite poza/captura chitantei sau scrie /platit (status
// `pending`, proprietarul primeste dovada + butoanele Aproba/Respinge) -> proprietarul
// verifica in contul lui si apasa Aproba (status `approved`) -> pasul de acord (src/consent.js)
// -> /inregistrare. Doar text si constante: fara dependente de Redis, importabil oriunde.

import { escapeMarkdownV2, tm } from './format.js';
import { DEFAULT_LANG } from './i18n.js';

export const PAID_COMMAND = '/platit';

const DEFAULT_PRICE_MDL = 50;

export function isPaywallEnabled(env = process.env) {
  return Boolean(env.PAYMENT_INSTRUCTIONS?.trim());
}

export function getPriceMdl(env = process.env) {
  const n = Number(env.PAYMENT_PRICE_MDL);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_PRICE_MDL;
}

/** Instructiunile din env: `\n` literal (cum se scrie intr-o variabila de mediu) devine rand nou. */
function instructionsLines(env) {
  return env.PAYMENT_INSTRUCTIONS.trim().replaceAll('\\n', '\n').split('\n').map((l) => escapeMarkdownV2(l));
}

/** Trimis unui chat fara acces (sau cu plata respinsa): pretul, ce primeste, cum plateste, cum confirma. */
export function buildPaymentInstructionsMessage(lang = DEFAULT_LANG, env = process.env) {
  return [
    `💳 *${tm(lang, 'payTitle', getPriceMdl(env))}*`,
    tm(lang, 'payWhat'),
    '',
    ...instructionsLines(env),
    '',
    tm(lang, 'payAfter'),
    '🔒 /confidentialitate',
  ].join('\n');
}
