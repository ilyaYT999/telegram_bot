# Telegram Bot Connector — cloud server starter

This is the server-side starter for a private ChatGPT MCP plugin. It is **not yet connected to a live cloud host or installed as a working ChatGPT plugin**. The server exposes an MCP endpoint at `/mcp` and a protected token setup page at `/setup`.

## Included tools

- `bot_info` — validate/read bot identity
- `send_message` — send a message to a chat the bot can already access
- `get_updates` — read updates using long polling (do not use alongside an active webhook)
- `get_chat`, `get_chat_member_count`
- `get_commands`, `set_commands`
- `set_bot_profile` — set bot name/descriptions
- `get_webhook_info`, `delete_webhook`
- `ban_chat_member`, `unban_chat_member` (requires suitable admin rights)

Telegram does not provide a universal list of every person who has interacted with a bot. A bot generally cannot start a private conversation with a user who has not started it first. Group moderation requires appropriate administrator permissions.

## Required environment variables

- `PORT` — supplied by most hosts
- `SETUP_PASSWORD` — strong password for `/setup`
- `MCP_API_KEY` — separate strong secret used in the `x-api-key` header for `/mcp`
- `ENCRYPTION_KEY` — exactly 64 hexadecimal characters (32 random bytes)
- `DATA_DIR` — persistent disk directory; defaults to `/data`

Generate secrets with a secure random generator, for example `openssl rand -hex 32`. Use different values for all three secrets. Do not commit them to source control or send them in ChatGPT messages. Enable HTTPS and attach a persistent disk at `/data`; without persistent storage the encrypted bot token will be lost on redeploy/restart.

## Deploy outline

1. Create a Node.js 20+ web service from this folder on a cloud host that supports persistent disks.
2. Set the environment variables above in the host's secret/environment settings.
3. Attach a persistent disk mounted at `/data`.
4. Deploy with `npm start` (the host runs `npm install` from `package.json`).
5. Open `https://YOUR-HOST/setup`, enter `SETUP_PASSWORD` and the bot token from BotFather. The server calls Telegram `getMe`; on success it stores the token encrypted on the persistent disk.
6. Configure the ChatGPT MCP connection to `https://YOUR-HOST/mcp` using API-key authentication with header name `x-api-key` and the `MCP_API_KEY` value.

## Important status

The package is a starting implementation. It has not been installed, deployed, security-audited, or verified against a live MCP host in this environment. The plugin's final `mcp.json` must use the real HTTPS URL assigned by your chosen host and the host's supported authentication configuration. Do not create a ChatGPT plugin pointing at a placeholder URL.
