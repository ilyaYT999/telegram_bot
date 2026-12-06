import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));
const PORT = Number(process.env.PORT || 3000);
const SETUP_PASSWORD = process.env.SETUP_PASSWORD;
const MCP_API_KEY = process.env.MCP_API_KEY;
const ENCRYPTION_KEY_HEX = process.env.ENCRYPTION_KEY;
const DATA_DIR = process.env.DATA_DIR || '/data';
const TOKEN_FILE = path.join(DATA_DIR, 'telegram-token.enc');
let botToken = null;

if (!SETUP_PASSWORD || !MCP_API_KEY || !ENCRYPTION_KEY_HEX || !/^[a-f0-9]{64}$/i.test(ENCRYPTION_KEY_HEX)) {
  console.error('Missing SETUP_PASSWORD, MCP_API_KEY, or 32-byte hex ENCRYPTION_KEY.');
  process.exit(1);
}
const encryptionKey = Buffer.from(ENCRYPTION_KEY_HEX, 'hex');

function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString('base64');
}
function decrypt(payload) {
  const raw = Buffer.from(payload, 'base64');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
async function loadToken() {
  try { botToken = decrypt(await fs.readFile(TOKEN_FILE, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') console.error('Could not decrypt saved bot token. Check ENCRYPTION_KEY.'); }
}
async function saveToken(token) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmp = `${TOKEN_FILE}.tmp`;
  await fs.writeFile(tmp, encrypt(token), { mode: 0o600 });
  await fs.rename(tmp, TOKEN_FILE);
  botToken = token;
}
async function telegram(method, params = {}) {
  if (!botToken) throw new Error('Сначала подключите Telegram-бота на странице /setup.');
  const response = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params),
    signal: AbortSignal.timeout(20000)
  });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.description || `Telegram API error (${response.status})`);
  return data.result;
}

app.get('/health', (_req, res) => res.json({ ok: true, service: 'Telegram Bot Connector' }));
app.get('/setup', (_req, res) => res.type('html').send(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Telegram Bot Connector</title><style>body{font:16px system-ui;max-width:520px;margin:10vh auto;padding:24px;background:#f4f6fb;color:#172033}main{background:white;padding:24px;border-radius:18px;box-shadow:0 8px 32px #17203312}input,button{box-sizing:border-box;width:100%;padding:13px;margin:8px 0;border:1px solid #ccd3df;border-radius:10px;font:inherit}button{background:#2368df;color:white;border:0;font-weight:650}small{color:#596579}#status{margin-top:14px}</style><main><h2>Telegram Bot Connector</h2><p>Подключение Telegram-бота</p><form id="f"><label>Пароль настройки<input name="password" type="password" autocomplete="current-password" required></label><label>Токен бота<input name="token" type="password" autocomplete="off" required></label><button>Проверить и подключить</button></form><div id="status" role="status"></div><small>Токен проверяется через getMe и хранится на сервере в зашифрованном виде. Не отправляйте его в чат.</small></main><script>document.getElementById('f').addEventListener('submit',async e=>{e.preventDefault();const f=e.target,s=document.getElementById('status');s.textContent='Проверяю токен…';try{const r=await fetch('/setup/connect',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:f.password.value,token:f.token.value})});const d=await r.json();s.textContent=r.ok?'Успешно! Бот @'+d.bot.username+' подключён.':'Ошибка: '+(d.error||'не удалось подключить');if(r.ok)f.token.value='';}catch{ s.textContent='Не удалось связаться с сервером.'}});</script></html>`));
app.post('/setup/connect', async (req, res) => {
  if (!safeEqual(String(req.body?.password || ''), SETUP_PASSWORD)) return res.status(401).json({ error: 'Неверный пароль настройки.' });
  const token = String(req.body?.token || '').trim();
  if (!/^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(token)) return res.status(400).json({ error: 'Похоже, формат токена неверный.' });
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(15000) });
    const data = await response.json();
    if (!response.ok || !data.ok) return res.status(400).json({ error: 'Telegram отклонил токен. Проверьте его в BotFather.' });
    await saveToken(token);
    res.json({ ok: true, bot: { id: data.result.id, username: data.result.username, first_name: data.result.first_name } });
  } catch (e) { res.status(502).json({ error: 'Не удалось проверить токен в Telegram.' }); }
});
function safeEqual(a, b) {
  const aa = Buffer.from(a); const bb = Buffer.from(b);
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}

function createMcpServer() {
  const server = new McpServer({ name: 'telegram-bot-connector', version: '0.1.0' });
  server.tool('bot_info', 'Показать информацию о подключённом Telegram-боте.', {}, async () => ({ content: [{ type: 'text', text: JSON.stringify(await telegram('getMe'), null, 2) }] }));
  server.tool('send_message', 'Отправить сообщение в чат, в котором бот уже может общаться.', { chat_id: z.union([z.string(), z.number()]), text: z.string().min(1).max(4096), disable_notification: z.boolean().optional() }, async ({ chat_id, text, disable_notification }) => ({ content: [{ type: 'text', text: JSON.stringify(await telegram('sendMessage', { chat_id, text, disable_notification }), null, 2) }] }));
  server.tool('get_updates', 'Получить новые обновления, доступные боту через long polling. Не используйте одновременно с активным webhook.', { limit: z.number().int().min(1).max(100).optional(), timeout: z.number().int().min(0).max(30).optional() }, async ({ limit = 20, timeout = 0 }) => ({ content: [{ type: 'text', text: JSON.stringify(await telegram('getUpdates', { limit, timeout }), null, 2) }] }));
  server.tool('get_chat', 'Получить доступную боту информацию о чате или пользователе по chat_id.', { chat_id: z.union([z.string(), z.number()]) }, async ({ chat_id }) => ({ content: [{ type: 'text', text: JSON.stringify(await telegram('getChat', { chat_id }), null, 2) }] }));
  server.tool('get_chat_member_count', 'Узнать количество участников указанного чата.', { chat_id: z.union([z.string(), z.number()]) }, async ({ chat_id }) => ({ content: [{ type: 'text', text: String(await telegram('getChatMemberCount', { chat_id })) }] }));
  server.tool('get_commands', 'Получить команды бота.', { scope_type: z.enum(['default','all_private_chats','all_group_chats','all_chat_administrators']).optional() }, async ({ scope_type }) => ({ content: [{ type: 'text', text: JSON.stringify(await telegram('getMyCommands', scope_type ? { scope: { type: scope_type } } : {}), null, 2) }] }));
  server.tool('set_commands', 'Установить список команд бота.', { commands: z.array(z.object({ command: z.string().min(1).max(32), description: z.string().min(1).max(256) })).max(100) }, async ({ commands }) => ({ content: [{ type: 'text', text: JSON.stringify(await telegram('setMyCommands', { commands }), null, 2) }] }));
  server.tool('set_bot_profile', 'Изменить имя, описание и короткое описание бота. Передавайте только нужные поля.', { name: z.string().max(64).optional(), description: z.string().max(512).optional(), short_description: z.string().max(120).optional() }, async (args) => {
    const results = {};
    if (args.name !== undefined) results.name = await telegram('setMyName', { name: args.name });
    if (args.description !== undefined) results.description = await telegram('setMyDescription', { description: args.description });
    if (args.short_description !== undefined) results.short_description = await telegram('setMyShortDescription', { short_description: args.short_description });
    return { content: [{ type: 'text', text: JSON.stringify(results, null, 2) }] };
  });
  server.tool('get_webhook_info', 'Посмотреть состояние webhook.', {}, async () => ({ content: [{ type: 'text', text: JSON.stringify(await telegram('getWebhookInfo'), null, 2) }] }));
  server.tool('delete_webhook', 'Отключить webhook, чтобы использовать get_updates.', { drop_pending_updates: z.boolean().optional() }, async ({ drop_pending_updates = false }) => ({ content: [{ type: 'text', text: JSON.stringify(await telegram('deleteWebhook', { drop_pending_updates }), null, 2) }] }));
  server.tool('ban_chat_member', 'Заблокировать пользователя в группе или канале. Бот должен иметь соответствующие права администратора.', { chat_id: z.union([z.string(), z.number()]), user_id: z.number(), revoke_messages: z.boolean().optional() }, async ({ chat_id, user_id, revoke_messages }) => ({ content: [{ type: 'text', text: JSON.stringify(await telegram('banChatMember', { chat_id, user_id, revoke_messages }), null, 2) }] }));
  server.tool('unban_chat_member', 'Снять блокировку пользователя в группе или канале.', { chat_id: z.union([z.string(), z.number()]), user_id: z.number(), only_if_banned: z.boolean().optional() }, async ({ chat_id, user_id, only_if_banned = true }) => ({ content: [{ type: 'text', text: JSON.stringify(await telegram('unbanChatMember', { chat_id, user_id, only_if_banned }), null, 2) }] }));
  return server;
}

app.all('/mcp', async (req, res) => {
  if (!safeEqual(String(req.get('x-api-key') || ''), MCP_API_KEY)) return res.status(401).json({ error: 'Unauthorized' });
  const server = createMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => { transport.close(); server.close(); });
  try { await server.connect(transport); await transport.handleRequest(req, res, req.body); }
  catch (error) { console.error('MCP request failed:', error.message); if (!res.headersSent) res.status(500).json({ error: 'MCP request failed' }); }
});

await loadToken();
app.listen(PORT, '0.0.0.0', () => console.error(`Telegram Bot Connector listening on ${PORT}`));
