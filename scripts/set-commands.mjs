// Inregistreaza comenzile in meniul nativ Telegram (butonul "Menu" de langa campul de
// text) -- apel unic, de rulat doar cand se schimba lista de comenzi, nu la fiecare
// deploy. Doua liste: una default (toata lumea, inclusiv straini care abia scriu botului
// prima data) si una restransa doar pentru proprietar (scope `chat`) -- proprietarul n-are
// ce face cu /inregistrare sau /sterge, datele lui vin din .env, nu din Redis.
//
// Rulare: node --env-file=.env scripts/set-commands.mjs

import { loadConfig } from '../src/config.js';
import { DEFAULT_LANG, LANGS, t } from '../src/i18n.js';
import { setMyCommands } from '../src/telegram.js';

const cfg = loadConfig();

const ALL_COMMANDS = {
  acum: 'helpNow',
  setari: 'helpSettings',
  notificari: 'helpNotify',
  inregistrare: 'helpRegister',
  limba: 'helpLanguage',
  confidentialitate: 'helpPrivacy',
  sterge: 'helpDelete',
  platit: 'helpPaid',
  help: 'helpHelp',
};

const commandsIn = (lang) =>
  Object.entries(ALL_COMMANDS).map(([command, key]) => ({ command, description: t(lang, key) }));

const OWNER_COMMANDS = [
  { command: 'acum', description: 'cele mai apropiate date' },
  { command: 'setari', description: 'setări' },
  { command: 'status', description: 'starea verificărilor' },
  { command: 'statistici', description: 'când apar locurile' },
  { command: 'cereri', description: 'cereri de acces' },
  { command: 'utilizatori', description: 'acces aprobat' },
  { command: 'revoca', description: 'retrage accesul: /revoca <chat_id>' },
  { command: 'limba', description: 'limba' },
  { command: 'help', description: 'comenzi' },
];

// Lista implicita (romana), apoi cate una pentru cei cu Telegram in rusa / engleza. Meniul urmeaza limba
// aplicatiei Telegram, nu /limba.
await setMyCommands(cfg.telegram.botToken, commandsIn(DEFAULT_LANG));
for (const lang of LANGS.filter((l) => l !== DEFAULT_LANG)) {
  await setMyCommands(cfg.telegram.botToken, commandsIn(lang), undefined, lang);
}
console.log('Setate comenzile pentru toata lumea:', Object.keys(ALL_COMMANDS).join(', '), `(${LANGS.join(', ')})`);

await setMyCommands(cfg.telegram.botToken, OWNER_COMMANDS, { type: 'chat', chat_id: cfg.telegram.chatId });
console.log('Setate comenzile pentru proprietar (chat', cfg.telegram.chatId, '):', OWNER_COMMANDS.map((c) => c.command).join(', '));
