// Mesajul pentru /status (doar admin): starea checker-ului, a limitei ASP si a invitatilor,
// ca sa nu mai trebuiasca citite logurile GitHub. Pur -- primeste datele deja adunate de
// webhook (Redis) si intoarce textul MarkdownV2; nu face I/O.

import { escapeMarkdownV2, formatBlockUntil, formatDateHuman, getLocalParts } from './format.js';

// Checker-ul ruleaza la 10 min (bucla din CI); peste 35 min fara nicio rulare inseamna ca lantul de joburi s-a rupt sau
// intarziat sau ca ceva e stricat -- exact semnalul pe care /status trebuie sa-l faca vizibil.
const STALE_AFTER_MS = 35 * 60 * 1000;

function hhmm(date) {
  const { hour, minute } = getLocalParts(date);
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function agoLabel(ms) {
  const minutes = Math.max(0, Math.round(ms / 60000));
  if (minutes < 60) return `acum ${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `acum ${h} h` : `acum ${h} h ${m} min`;
}

function line(icon, text) {
  return `${icon} ${escapeMarkdownV2(text)}`;
}

/** "tot activ" sau doar ce e oprit -- scurt, ca sa incapa intr-o linie. */
export function summarizePrefs(prefs) {
  const off = [];
  if (!prefs.teoretic) off.push('teoretic');
  if (!prefs.practic) off.push('practic');
  if (!prefs.obisnuit) off.push('obișnuit');
  if (!prefs.urgent) off.push('urgent');
  const names = { radautanu: 'Rădăuțanu', ieasilor: 'Ieșilor', salcamilor: 'Salcâmilor' };
  for (const [id, label] of Object.entries(names)) {
    if (prefs.locations[id] === false) off.push(`practic ${label}`);
  }
  const parts = [off.length === 0 ? 'toate categoriile active' : `oprit: ${off.join(', ')}`];
  if (prefs.gearbox === 'automata') parts.push('cutie automată');
  if (prefs.lastExam) parts.push(`ultimul examen ${formatDateHuman(prefs.lastExam)}`);
  if (prefs.from) parts.push(`doar de la ${formatDateHuman(prefs.from)}`);
  if (prefs.before) parts.push(`doar până la ${formatDateHuman(prefs.before)}`);
  if (prefs.paused) parts.unshift('ALERTE OPRITE (am programat)');
  return parts.join(' · ');
}

/**
 * owner  = status:owner din Redis ({ lastRun, aspDaily, rateLimitedUntil, consecutiveFailures }) sau null
 * guests = status:guests ({ at, checked, skipped, sent, failed }) sau null
 * counts = { approved, registered, notifyOff, pending }
 * ownerBlockedUntil = Date | null -- blocarea /acum pentru IDNP-ul adminului (getAspBlock)
 */
export function buildStatusMessage({ now = new Date(), owner, guests, counts, ownerBlockedUntil, prefs }) {
  const lines = [`📊 *${escapeMarkdownV2('Status')}*`];

  // --- Checker ---
  if (owner?.lastRun) {
    const last = new Date(owner.lastRun);
    const age = now.getTime() - last.getTime();
    const cadence = owner.nextIntervalSeconds ? ` · la ~${Math.round(owner.nextIntervalSeconds / 60)} min` : '';
    lines.push(line('⏱', `${hhmm(last)} (${agoLabel(age)})${cadence}`));
    // Cu cadenta adaptiva intervalul poate ajunge la 30 min: pragul urmeaza intervalul curent.
    const staleAfter = Math.max(STALE_AFTER_MS, (owner.nextIntervalSeconds ?? 0) * 1000 * 2.5);
    if (age > staleAfter) lines.push(line('⚠️', 'Checker oprit? Verifică Actions.'));
    const count = owner.aspDaily?.count ?? 0;
    const backupCount = owner.aspDailyBackup?.count ?? 0;
    lines.push(line('🔌', `Cereri ASP azi: ${count}${backupCount > 0 ? ` + ${backupCount} pe rezervă` : ''}`));
    // Limitele apar doar cat sunt active.
    for (const [iso, label] of [[owner.rateLimitedUntil, 'Limită ASP'], [owner.backupRateLimitedUntil, 'Limită ASP pe rezervă']]) {
      const until = iso ? new Date(iso) : null;
      if (until && until > now) lines.push(line('🚦', `${label} până la ${formatBlockUntil(until, now)}`));
    }
    // O singura categorie stricata (ex. filiala redenumita de ASP) nu da niciun mesaj automat: se vede aici.
    if (owner.unread?.length > 0) lines.push(line('⚠️', `Necitite: ${owner.unread.join(', ')}`));
    if (owner.consecutiveFailures > 0) lines.push(line('⚠️', `Eșecuri la rând: ${owner.consecutiveFailures}`));
  } else {
    lines.push(line('⏱', 'Nicio verificare încă.'));
  }
  if (ownerBlockedUntil) lines.push(line('⏸', `/acum blocat până la ${formatBlockUntil(ownerBlockedUntil, now)}`));

  // --- Invitati ---
  lines.push('');
  lines.push(
    line('👥', `${counts.approved} aprobați · ${counts.registered} înregistrați · ${counts.notifyOff} fără alerte · ${counts.pending} în așteptare`),
  );
  if (guests?.at) {
    lines.push(
      line('📬', `${hhmm(new Date(guests.at))}: ${guests.checked} verificați · ${guests.skipped} săriți · ${guests.sent} mesaje · ${guests.failed} eșuați`),
    );
  }

  // --- Setari ---
  lines.push('', line('⚙️', summarizePrefs(prefs)));
  return lines.join('\n');
}
