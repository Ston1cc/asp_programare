// Aviz de confidentialitate + acord explicit, ceruta INAINTE ca un invitat sa-si introduca
// IDNP-ul (si inainte ca botul sa-i prelucreze orice date). Doar text si constante, fara
// dependente de Redis -- importabil si din src/guests.js.
//
// Textul descrie ce face codul in realitate (nu promite mai mult): datele se trimit la ASP la
// fiecare verificare, sunt criptate in Redis cu retentie de 90 de zile (PERSON_TTL_SECONDS din
// userStore.js -- tine-le sincronizate) si administratorul le poate citi tehnic (are cheia).
// Cand schimbi textul in mod material, creste CONSENT_VERSION: toti invitatii vor trebui sa
// accepte din nou (guests.js nu mai prelucreaza pana atunci, webhook-ul cere acordul).
//
// NU e text validat juridic -- de revizuit cu un jurist inainte de a lua bani pe serviciu.

import { tm } from './format.js';
import { DEFAULT_LANG, t } from './i18n.js';

export const CONSENT_VERSION = '2026-11-27';
export const PRIVACY_COMMAND = '/confidentialitate';

const RETENTION_DAYS = 90;

/** Acordul salvat e valid doar pentru versiunea curenta a textului. */
export function hasValidConsent(record) {
  return record?.version === CONSENT_VERSION;
}

const DEFAULT_CONTACT = '@xydamian';

/** Textul complet al avizului (pentru /confidentialitate si ca parte din promptul de acord). */
export function buildPrivacyText(lang = DEFAULT_LANG, env = process.env) {
  return [
    `🔒 *${tm(lang, 'privacyTitle')}*`,
    '',
    tm(lang, 'privacyWhat'),
    tm(lang, 'privacyPurpose'),
    tm(lang, 'privacyNoSharing'),
    tm(lang, 'privacyStorage', RETENTION_DAYS),
    tm(lang, 'privacyAccess'),
    tm(lang, 'privacyWithdraw'),
    tm(lang, 'privacyContact', env.PRIVACY_CONTACT?.trim() || DEFAULT_CONTACT),
  ].join('\n');
}

export function consentKeyboard(lang = DEFAULT_LANG) {
  return {
    inline_keyboard: [
      [
        { text: t(lang, 'btnConsentYes'), callback_data: 'consent:yes' },
        { text: t(lang, 'btnConsentNo'), callback_data: 'consent:no' },
      ],
    ],
  };
}

/** Promptul de acord: avizul complet + intrebarea; butoanele se ataseaza la trimitere. */
export function buildConsentPrompt(lang = DEFAULT_LANG, env = process.env) {
  return `${buildPrivacyText(lang, env)}\n\n${tm(lang, 'consentQuestion')}`;
}
