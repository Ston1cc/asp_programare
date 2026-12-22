// Mediu de test pentru webhook: variabile false, Redis in memorie si `fetch` fals. Nimic nu
// ajunge in retea. Importa acest modul INAINTEA codului testat.
import { register } from 'node:module';
import { markdownError } from './markdown.mjs';

const fakeRedis = new URL('./fake-redis.mjs', import.meta.url).href;
const hooks = `export async function resolve(specifier, context, next) {
  if (specifier === 'redis') return { url: ${JSON.stringify(fakeRedis)}, shortCircuit: true };
  return next(specifier, context);
}`;
register(`data:text/javascript,${encodeURIComponent(hooks)}`);

export const OWNER_ID = 1000;

Object.assign(process.env, {
  ASP_IDNP: '0000000000000',
  ASP_DOC_SERIES: 'A00000000',
  ASP_DOC_ISSUE_DATE: '2020-01-01T00:00:00',
  TELEGRAM_BOT_TOKEN: 'test-token',
  TELEGRAM_CHAT_ID: String(OWNER_ID),
  TELEGRAM_WEBHOOK_SECRET: 'test-secret',
  REDIS_URL: 'redis://fake',
  USER_DATA_KEY: Buffer.alloc(32, 7).toString('base64'),
});
for (const key of ['ASP_IDNP_2', 'ASP_DOC_SERIES_2', 'ASP_DOC_ISSUE_DATE_2', 'PAYMENT_INSTRUCTIONS']) delete process.env[key];

/** Toate cererile iesite: { url, method (Telegram) , body }. */
export const calls = [];
/** Mesajele refuzate pentru MarkdownV2 invalid; un test poate cere sa fie goala. */
export const invalidMessages = [];

/** Raspunsuri proprii unui test: `(href, method, body) => Response | undefined` (undefined = implicit). */
export const fake = { respond: null };

globalThis.fetch = async (url, options = {}) => {
  const href = String(url);
  const body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
  const method = href.includes('api.telegram.org') ? href.split('/').pop() : null;
  calls.push({ url: href, method, body });
  const custom = await fake.respond?.(href, method, body, options);
  if (custom) return custom;
  if (method) {
    // Ca Telegram: un caracter rezervat neescapat = 400, mesajul nu pleaca.
    const invalid = body?.parse_mode === 'MarkdownV2' ? markdownError(body.text) : null;
    if (invalid) {
      invalidMessages.push(body.text);
      return new Response(JSON.stringify({ ok: false, description: `character '${invalid}' is reserved` }), { status: 400 });
    }
    return new Response(JSON.stringify({ ok: true, result: { message_id: calls.length } }), { status: 200 });
  }
  return new Response('fara retea in teste', { status: 500 });
};

export const aspCalls = () => calls.filter((c) => !c.method);
export const sentTo = (chatId) => calls.filter((c) => c.method === 'sendMessage' && String(c.body.chat_id) === String(chatId));
