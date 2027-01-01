// Textele botului in romana, rusa si engleza, una langa alta ca sa nu se desincronizeze
// (test/i18n.test.mjs verifica sa existe toate trei). Pur, fara importuri: folosit si de CI.
//
// Textele sunt simple, NEescapate: apelantul foloseste `tm` (format.js) pentru mesaje MarkdownV2 si
// `t` pentru butoane si raspunsurile scurte la butoane. Mesajele doar pentru proprietar (/status,
// /statistici, /cereri, health, watchdog) raman in romana si nu sunt aici.

export const LANGS = ['ro', 'ru', 'en'];
export const DEFAULT_LANG = 'ro';
export const LANG_NAMES = { ro: 'Română', ru: 'Русский', en: 'English' };

export function isLang(v) {
  return LANGS.includes(v);
}

/** Limba din `from.language_code` (Telegram), pentru un chat care nu a ales inca una. */
export function detectLang(languageCode) {
  const code = String(languageCode ?? '').toLowerCase().split('-')[0];
  return isLang(code) ? code : DEFAULT_LANG;
}

export const DAY_NAMES = {
  ro: ['Dum', 'Lun', 'Mar', 'Mie', 'Joi', 'Vin', 'Sâm'],
  ru: ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'],
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
};

export const MONTH_NAMES = {
  ro: ['ian', 'feb', 'mar', 'apr', 'mai', 'iun', 'iul', 'aug', 'sept', 'oct', 'noi', 'dec'],
  ru: ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'],
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
};

// ro/en: [singular, plural]; ru: [1, 2-4, 5+].
const UNITS = {
  day: { ro: ['zi', 'zile'], ru: ['день', 'дня', 'дней'], en: ['day', 'days'] },
  slot: { ro: ['loc', 'locuri'], ru: ['место', 'места', 'мест'], en: ['slot', 'slots'] },
};

/** "24 de zile", "24 дня", "24 days": numar + substantiv acordat. */
export function countLabel(lang, n, unit) {
  const forms = UNITS[unit][lang];
  if (lang === 'ru') {
    const d = n % 10;
    const h = n % 100;
    if (d === 1 && h !== 11) return `${n} ${forms[0]}`;
    return `${n} ${d >= 2 && d <= 4 && (h < 12 || h > 14) ? forms[1] : forms[2]}`;
  }
  const noun = n === 1 ? forms[0] : forms[1];
  // Gramatica romana: numerele >= 20 cer "de" ("24 de zile", "20 de locuri").
  return lang === 'ro' && n >= 20 ? `${n} de ${noun}` : `${n} ${noun}`;
}

// Regula: cat mai scurt. Un mesaj spune ce s-a intamplat si, doar daca trebuie, ce comanda urmeaza.
// Explicatiile stau la pasul la care folosesc (ex. pauza dupa examen: in `askLastExam`).
export const TEXTS = {
  // --- Zile si categorii ---
  theory: { ro: 'Teoretic', ru: 'Теория', en: 'Theory' },
  practical: { ro: 'Practic', ru: 'Практика', en: 'Practical' },
  regularLabel: { ro: 'obișnuit', ru: 'обычная', en: 'regular' },
  urgentLabel: { ro: 'urgent', ru: 'срочная', en: 'urgent' },
  automatic: { ro: 'automat', ru: 'автомат', en: 'automatic' },
  noFreeDays: { ro: 'fără locuri', ru: 'нет мест', en: 'nothing free' },
  tomorrow: { ro: '(mâine)', ru: '(завтра)', en: '(tomorrow)' },

  // --- Alerta ---
  alertTitle: { ro: 'Zi mai devreme!', ru: 'Есть день раньше!', en: 'Earlier day!' },
  alertGoneTitle: { ro: 'Ocupat', ru: 'Уже занято', en: 'Taken' },
  alertWas: { ro: (d) => `era ${d}`, ru: (d) => `было ${d}`, en: (d) => `was ${d}` },
  optOut: { ro: '🔕 Oprești: /notificari', ru: '🔕 Выключить: /notificari', en: '🔕 Turn off: /notificari' },
  btnBook: { ro: '🗓 Programează-te', ru: '🗓 Записаться', en: '🗓 Book' },
  btnBooked: { ro: '✅ Am programat', ru: '✅ Уже записан(а)', en: '✅ Booked' },
  btnResume: { ro: '▶️ Pornește alertele', ru: '▶️ Включить уведомления', en: '▶️ Turn alerts on' },
  alertsOff: { ro: 'Alerte oprite.', ru: 'Уведомления выключены.', en: 'Alerts off.' },
  bookedReply: { ro: '🎉 Felicitări! Alerte oprite.', ru: '🎉 Поздравляю! Уведомления выключены.', en: '🎉 Congrats! Alerts off.' },

  // --- /acum ---
  liveUnread: {
    ro: (n, total) => `⚠️ ${n}/${total} necitite, încearcă iar.`,
    ru: (n, total) => `⚠️ Не прочитано: ${n}/${total}, попробуйте ещё раз.`,
    en: (n, total) => `⚠️ ${n}/${total} not read, try again.`,
  },
  aspLimited: {
    ro: (when) => `⏸ Limita zilnică ASP. Încearcă după ${when}.`,
    ru: (when) => `⏸ Дневной лимит ASP. Попробуйте после ${when}.`,
    en: (when) => `⏸ ASP daily limit. Try after ${when}.`,
  },
  checkedRecently: { ro: '⏳ Așteaptă un minut.', ru: '⏳ Подождите минуту.', en: '⏳ Wait a minute.' },
  unavailable: {
    ro: '⚠️ Indisponibil acum. Încearcă mai târziu.',
    ru: '⚠️ Сейчас недоступно. Попробуйте позже.',
    en: '⚠️ Unavailable now. Try later.',
  },

  // --- /setari ---
  settingsTitle: { ro: 'Setări', ru: 'Настройки', en: 'Settings' },
  btnTheory: { ro: 'Teoretic', ru: 'Теория', en: 'Theory' },
  btnPractical: { ro: 'Practic', ru: 'Практика', en: 'Practical' },
  btnRegular: { ro: 'Obișnuit', ru: 'Обычная', en: 'Regular' },
  btnUrgent: { ro: 'Urgent', ru: 'Срочная', en: 'Urgent' },
  btnManual: { ro: 'Mecanică', ru: 'Механика', en: 'Manual' },
  btnAutomatic: { ro: 'Automată', ru: 'Автомат', en: 'Automatic' },
  btnFrom: { ro: (v) => `De la: ${v}`, ru: (v) => `С: ${v}`, en: (v) => `From: ${v}` },
  btnBefore: { ro: (v) => `Până la: ${v}`, ru: (v) => `До: ${v}`, en: (v) => `Until: ${v}` },
  btnLastExam: { ro: (v) => `Ultimul examen: ${v}`, ru: (v) => `Последний экзамен: ${v}`, en: (v) => `Last exam: ${v}` },
  askFrom: {
    ro: '📅 Alerte de la data (ZZ.LL.AAAA). 0 = șterge.',
    ru: '📅 Уведомления с даты (ДД.ММ.ГГГГ). 0 = удалить.',
    en: '📅 Alerts from date (DD.MM.YYYY). 0 = clear.',
  },
  askBefore: {
    ro: '📅 Alerte până la data (ZZ.LL.AAAA). 0 = șterge.',
    ru: '📅 Уведомления до даты (ДД.ММ.ГГГГ). 0 = удалить.',
    en: '📅 Alerts until date (DD.MM.YYYY). 0 = clear.',
  },
  askLastExam: {
    ro: (th, pr) => `🗓 Data ultimului examen (ZZ.LL.AAAA). 0 = șterge.\nFără „Până la”, ascund primele ${th} zile (teoretic) / ${pr} zile (practic) de după.`,
    ru: (th, pr) => `🗓 Дата последнего экзамена (ДД.ММ.ГГГГ). 0 = удалить.\nЕсли «До» не задано, скрываю первые ${th} дней (теория) / ${pr} дней (практика) после него.`,
    en: (th, pr) => `🗓 Last exam date (DD.MM.YYYY). 0 = clear.\nWithout “Until”, I hide the first ${th} days (theory) / ${pr} days (practical) after it.`,
  },
  badPrefDate: {
    ro: '❌ Dată greșită. Ex: 25.12.2027, sau 0 = șterge.',
    ru: '❌ Неверная дата. Пример: 25.12.2027, или 0 = удалить.',
    en: '❌ Wrong date. E.g. 25.12.2027, or 0 = clear.',
  },
  beforeInPast: { ro: '❌ „Până la” e în trecut. Altă dată?', ru: '❌ «До» уже в прошлом. Другая дата?', en: '❌ “Until” is in the past. Another date?' },
  fromAfterBefore: { ro: '❌ „De la” e după „Până la”. Altă dată?', ru: '❌ «С» позже, чем «До». Другая дата?', en: '❌ “From” is after “Until”. Another date?' },
  lastExamAfterBefore: {
    ro: '❌ „Ultimul examen” e după „Până la”. Altă dată?',
    ru: '❌ «Последний экзамен» позже, чем «До». Другая дата?',
    en: '❌ “Last exam” is after “Until”. Another date?',
  },
  checkNothing: { ro: 'Nimic bifat, nu verific.', ru: 'Ничего не выбрано, не проверяю.', en: 'Nothing selected, not checking.' },
  checkEvery: {
    ro: (min) => `Verific la ~${min} min. Mai puține bifate = mai des.`,
    ru: (min) => `Проверяю раз в ~${min} мин. Меньше отмечено = чаще.`,
    en: (min) => `Checking every ~${min} min. Fewer selected = more often.`,
  },
  notePaused: { ro: '⏸ Alerte oprite: /setari', ru: '⏸ Уведомления выключены: /setari', en: '⏸ Alerts off: /setari' },
  noteExpired: {
    ro: (d) => `⚠️ „Până la” ${d} a trecut: /setari`,
    ru: (d) => `⚠️ «До» ${d} уже прошло: /setari`,
    en: (d) => `⚠️ “Until” ${d} has passed: /setari`,
  },
  noteAfterExam: {
    ro: (th, pr) => `🎯 teoretic de la ${th}, practic de la ${pr}`,
    ru: (th, pr) => `🎯 теория с ${th}, практика с ${pr}`,
    en: (th, pr) => `🎯 theory from ${th}, practical from ${pr}`,
  },
  noteFrom: { ro: (d) => `🎯 de la ${d}`, ru: (d) => `🎯 с ${d}`, en: (d) => `🎯 from ${d}` },
  noteUntil: { ro: (d) => `🎯 până la ${d}`, ru: (d) => `🎯 до ${d}`, en: (d) => `🎯 until ${d}` },
  noCategories: { ro: '⚠️ Nimic bifat: /setari', ru: '⚠️ Ничего не выбрано: /setari', en: '⚠️ Nothing selected: /setari' },

  // --- Limba ---
  langSaved: { ro: '✅ Română · /help', ru: '✅ Русский · /help', en: '✅ English · /help' },

  // --- Date personale, notificari ---
  deleteConfirm: {
    ro: '🗑️ Șterg datele, setările și alertele?',
    ru: '🗑️ Удалить данные, настройки и уведомления?',
    en: '🗑️ Delete your data, settings and alerts?',
  },
  deleteDone: {
    ro: '🗑️ Șters, acord retras. De la capăt: /inregistrare',
    ru: '🗑️ Удалено, согласие отозвано. Начать заново: /inregistrare',
    en: '🗑️ Deleted, consent withdrawn. Start again: /inregistrare',
  },
  cancelled: { ro: 'Anulat.', ru: 'Отменено.', en: 'Cancelled.' },
  btnDeleteYes: { ro: '🗑️ Șterge', ru: '🗑️ Удалить', en: '🗑️ Delete' },
  btnDeleteNo: { ro: 'Anulează', ru: 'Отмена', en: 'Cancel' },
  toastNoAccess: { ro: 'Nu ai acces.', ru: 'Нет доступа.', en: 'No access.' },
  notifyOn: { ro: '🔔 Alerte pornite.', ru: '🔔 Уведомления включены.', en: '🔔 Alerts on.' },
  notifyOff: { ro: '🔕 Alerte oprite.', ru: '🔕 Уведомления выключены.', en: '🔕 Alerts off.' },
  needsRegistration: { ro: 'Mai întâi: /inregistrare', ru: 'Сначала: /inregistrare', en: 'First: /inregistrare' },
  scrubbed: {
    ro: 'Am șters mesajul: părea să conțină date personale. Începe cu /inregistrare',
    ru: 'Сообщение удалено: похоже на личные данные. Начните с /inregistrare',
    en: 'Message deleted: it looked like personal data. Start with /inregistrare',
  },

  // --- Inregistrare ---
  askIdnp: { ro: '1/3 · IDNP (13 cifre)', ru: '1/3 · IDNP (13 цифр)', en: '1/3 · IDNP (13 digits)' },
  askSeria: {
    ro: '2/3 · Seria și numărul buletinului (ex: AB1234567)',
    ru: '2/3 · Серия и номер удостоверения (напр. AB1234567)',
    en: '2/3 · ID card series and number (e.g. AB1234567)',
  },
  askDate: {
    ro: '3/3 · Data eliberării buletinului (ex: 01.01.2020)',
    ru: '3/3 · Дата выдачи удостоверения (напр. 01.01.2020)',
    en: '3/3 · ID card issue date (e.g. 01.01.2020)',
  },
  registerScrub: {
    ro: '🔒 Îți șterg mesajele cu date imediat.',
    ru: '🔒 Сообщения с данными сразу удаляю.',
    en: '🔒 I delete your messages with data right away.',
  },
  badIdnp: { ro: '❌ IDNP greșit.', ru: '❌ Неверный IDNP.', en: '❌ Wrong IDNP.' },
  badSeria: { ro: '❌ Format greșit.', ru: '❌ Неверный формат.', en: '❌ Wrong format.' },
  badIssueDate: { ro: '❌ Dată greșită.', ru: '❌ Неверная дата.', en: '❌ Wrong date.' },
  registerDone: {
    ro: '✅ Gata! Te anunț când apare o zi mai devreme.\n/acum · /setari',
    ru: '✅ Готово! Сообщу, когда появится день раньше.\n/acum · /setari',
    en: '✅ Done! I’ll tell you when an earlier day opens.\n/acum · /setari',
  },

  // --- Acces ---
  accessPending: { ro: '⏳ Cererea așteaptă aprobarea.', ru: '⏳ Заявка ждёт одобрения.', en: '⏳ Your request is waiting for approval.' },
  accessDenied: { ro: '❌ Cerere respinsă.', ru: '❌ Заявка отклонена.', en: '❌ Request declined.' },
  accessRequested: {
    ro: '👋 Cerere trimisă. Îți scriu când e aprobată.',
    ru: '👋 Заявка отправлена. Напишу, когда одобрят.',
    en: '👋 Request sent. I’ll message you once it’s approved.',
  },
  accessApproved: { ro: '✅ Aprobat! Continuă: /inregistrare', ru: '✅ Одобрено! Дальше: /inregistrare', en: '✅ Approved! Next: /inregistrare' },

  // --- /help si meniul de comenzi Telegram (scripts/set-commands.mjs) ---
  helpNow: { ro: 'cele mai apropiate date', ru: 'ближайшие даты', en: 'nearest dates' },
  helpSettings: { ro: 'setări', ru: 'настройки', en: 'settings' },
  helpNotify: { ro: 'alerte pornite/oprite', ru: 'уведомления вкл/выкл', en: 'alerts on/off' },
  helpRegister: { ro: 'introdu datele', ru: 'ввести данные', en: 'enter your details' },
  helpDelete: { ro: 'șterge datele mele', ru: 'удалить мои данные', en: 'delete my data' },
  helpPrivacy: { ro: 'ce fac cu datele tale', ru: 'что я делаю с данными', en: 'what I do with your data' },
  helpLanguage: { ro: 'limba', ru: 'язык', en: 'language' },
  helpPaid: { ro: 'am plătit', ru: 'я оплатил(а)', en: 'I have paid' },
  helpHelp: { ro: 'comenzi', ru: 'команды', en: 'commands' },
  helpNeedsApproval: { ro: 'Pentru acces: /start', ru: 'Для доступа: /start', en: 'For access: /start' },

  // --- Confidentialitate (acelasi continut in toate limbile; vezi CONSENT_VERSION in consent.js) ---
  privacyTitle: { ro: 'Datele tale', ru: 'Ваши данные', en: 'Your data' },
  privacyWhat: {
    ro: '• Ce păstrez: IDNP, seria, numărul și data eliberării buletinului; ID-ul chatului și numele din Telegram.',
    ru: '• Что храню: IDNP, серию, номер и дату выдачи удостоверения; ID чата и имя в Telegram.',
    en: '• What I keep: IDNP, ID card series, number and issue date; Telegram chat ID and name.',
  },
  privacyPurpose: {
    ro: '• De ce: doar ca să verific calendarul ASP și să te anunț. Datele merg la ASP (eservicii.gov.md) la fiecare verificare.',
    ru: '• Зачем: только чтобы проверять календарь ASP и уведомлять вас. Данные уходят в ASP (eservicii.gov.md) при каждой проверке.',
    en: '• Why: only to check the ASP calendar and alert you. Your data goes to ASP (eservicii.gov.md) at every check.',
  },
  privacyNoSharing: { ro: '• Nu le dau altcuiva și nu le vând.', ru: '• Больше никому не передаю и не продаю.', en: '• I don’t share them with anyone else or sell them.' },
  privacyStorage: {
    ro: (days) => `• Unde: criptate (AES-256) în Redis, procesate pe Vercel. Mesajele cu date se șterg din chat.`
      + ` Datele se șterg după ${days} de zile sau cu /sterge.`,
    ru: (days) => `• Где: зашифрованы (AES-256) в Redis, обработка на Vercel. Сообщения с данными удаляются из чата.`
      + ` Данные удаляются через ${days} дней или командой /sterge.`,
    en: (days) => `• Where: encrypted (AES-256) in Redis, processed on Vercel. Messages with data are deleted from the chat.`
      + ` Data is deleted after ${days} days or with /sterge.`,
  },
  privacyAccess: {
    ro: '• Acces: administratorul are cheia și le poate citi tehnic, doar ca să rezolve o problemă.',
    ru: '• Доступ: у администратора есть ключ, технически он может их прочитать, но только для решения проблемы.',
    en: '• Access: the administrator holds the key and can technically read them, only to fix a problem.',
  },
  privacyWithdraw: {
    ro: '• Retragi acordul oricând: /sterge. Fără acord, botul nu poate funcționa.',
    ru: '• Отозвать согласие можно в любой момент: /sterge. Без согласия бот работать не может.',
    en: '• Withdraw consent any time: /sterge. Without consent the bot can’t work.',
  },
  privacyContact: { ro: (c) => `• Operator: administratorul botului, ${c}`, ru: (c) => `• Оператор: администратор бота, ${c}`, en: (c) => `• Operator: the bot administrator, ${c}` },
  consentQuestion: {
    ro: 'Ești de acord cu prelucrarea datelor în acest scop?',
    ru: 'Вы согласны на обработку данных для этой цели?',
    en: 'Do you agree to your data being processed for this purpose?',
  },
  btnConsentYes: { ro: '✅ De acord', ru: '✅ Да, согласие даю', en: '✅ I agree' },
  btnConsentNo: { ro: '❌ Nu', ru: '❌ Нет', en: '❌ No' },
  consentGiven: { ro: '✅ Acord salvat.', ru: '✅ Согласие сохранено.', en: '✅ Consent saved.' },
  consentDeclined: { ro: '🛑 Nu salvez nimic. Te răzgândești: /start', ru: '🛑 Ничего не сохраняю. Передумаете: /start', en: '🛑 Nothing saved. Changed your mind: /start' },
  consentRenewal: {
    ro: 'ℹ️ Alertele sunt oprite până accepți:',
    ru: 'ℹ️ Уведомления остановлены, пока вы не согласитесь:',
    en: 'ℹ️ Alerts are paused until you agree:',
  },

  // --- Plata ---
  payTitle: { ro: (p) => `Acces: ${p} MDL, o singură dată`, ru: (p) => `Доступ: ${p} MDL, один раз`, en: (p) => `Access: ${p} MDL, one time` },
  payWhat: {
    ro: 'Alerte când apare o zi mai devreme la examen.',
    ru: 'Уведомления, когда появляется более ранний день экзамена.',
    en: 'Alerts when an earlier exam day opens.',
  },
  payAfter: {
    ro: 'Apoi trimite aici chitanța (poză) sau /platit.',
    ru: 'Затем пришлите сюда квитанцию (фото) или /platit.',
    en: 'Then send the receipt here (photo) or /platit.',
  },
  payPending: {
    ro: '⏳ Verific plata. Îți scriu când e gata.',
    ru: '⏳ Проверяю оплату. Напишу, когда будет готово.',
    en: '⏳ Checking the payment. I’ll message you when it’s done.',
  },
  payDenied: { ro: '❌ Plată neconfirmată. Retrimite chitanța.', ru: '❌ Оплата не подтверждена. Пришлите квитанцию ещё раз.', en: '❌ Payment not confirmed. Send the receipt again.' },
};

/** Textul simplu (neescapat) pentru `key`. O cheie gresita arunca: e o greseala de cod, prinsa de teste. */
export function t(lang, key, ...args) {
  const entry = TEXTS[key];
  if (!entry) throw new Error(`Text lipsa in i18n.js: ${key}`);
  const text = entry[lang] ?? entry[DEFAULT_LANG];
  return typeof text === 'function' ? text(...args) : text;
}

/** "Practic urgent · Salcâmilor 28": eticheta unei categorii ASP, in limba chat-ului. */
export function categoryLabel(category, lang = DEFAULT_LANG) {
  const exam = t(lang, category.examType === 'teoretic' ? 'theory' : 'practical');
  const parts = [`${exam} ${t(lang, category.urgent ? 'urgentLabel' : 'regularLabel')}`];
  if (category.gearbox === 'automata') parts.push(t(lang, 'automatic'));
  if (category.examType === 'practic') parts.push(category.locationShort);
  return parts.join(' · ');
}

// --- Alegerea limbii ---

export const LANGUAGE_COMMANDS = new Set(['/limba', '/lang', '/language']);
export const LANGUAGE_PROMPT = '🌐';
export const LANGUAGE_KEYBOARD = {
  inline_keyboard: [LANGS.map((lang) => ({ text: LANG_NAMES[lang], callback_data: `lang:${lang}` }))],
};
