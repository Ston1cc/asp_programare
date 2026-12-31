// Incarcat cu --import inaintea lui src/index.js: `fetch` fals, fara retea. TELEGRAM_STATUS = raspunsul Telegram.
let prefsCalls = 0;
// Pauzele dintre reincercari nu trebuie asteptate pe bune.
const realSetTimeout = globalThis.setTimeout;
if (process.env.ASP_DOWN) globalThis.setTimeout = (fn, _ms, ...args) => realSetTimeout(fn, 1, ...args);
globalThis.fetch = async (url, options = {}) => {
  const href = String(url);
  if (href.includes('api.telegram.org')) {
    console.log('TELEGRAM', href.split('/').pop(), JSON.parse(options.body).text);
    return new Response(JSON.stringify({ ok: true, result: { message_id: 7 } }), { status: Number(process.env.TELEGRAM_STATUS) });
  }
  if (href.includes('/get-service/') && process.env.ASP_DOWN) {
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) });
  }
  if (href.includes('/get-service/')) return new Response('a'.repeat(64));
  if (href.includes('/qmatic/locations/')) {
    const { CATEGORIES } = await import('../../src/config.js');
    return new Response(JSON.stringify(CATEGORIES.map((c) => ({ id: 1, name: c.locationName }))));
  }
  if (href.endsWith('/qmatic/dates')) return new Response(JSON.stringify(process.env.OPEN_DAY ? [{ date: process.env.OPEN_DAY, timeSlots: 1 }] : []));
  // Primul raspuns pica (cold start pe Vercel), al doilea merge.
  if (href.endsWith('/api/owner-prefs')) {
    prefsCalls += 1;
    if (prefsCalls === 1) return new Response('{}', { status: 500 });
    return new Response(JSON.stringify({ prefs: { practic: false, urgent: false } }));
  }
  throw new Error(`cerere neasteptata: ${href}`);
};
