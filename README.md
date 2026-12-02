# quroulette (`@QuletteBot`)

Quantum Russian Roulette Telegram bot running on Cloudflare Workers + SQLite Durable Objects, powered by real IBM Quantum randomness via [`quflip.codebam.ca`](https://quflip.codebam.ca).

## How it works
- `/newgame` opens a single-message lobby with **Join** and **Leave** buttons (edited in place; players can rejoin after 60s to add another slot).
- Once at least **6 entries** join (configurable via `/set_minimum_players 2-50`), a **15-second countdown** starts (`/countdown 5-120`).
- When the countdown finishes, a Durable Object alarm pulls unbiased quantum bits from `quflip.codebam.ca` using rejection sampling to pick 1 loser, applies the chat's punishment mode (`dare`, `mute`, or `kick`), and updates per-chat stats.

## Commands
- `/newgame` — Open a quantum roulette lobby
- `/join` · `/leave` — Enter or exit the current round
- `/set_minimum_players 2-50` — Minimum entries required to trigger the countdown (default: 6)
- `/countdown 5-120` — Countdown seconds before firing (default: 15)
- `/mode dare|mute|kick` — Loser fate (default: `dare`; `mute` and `kick` fall back to a dare if the bot isn't an admin)
- `/dares` · `/adddare <text>` — View or add custom chat dares
- `/stats` — Chat scoreboard
- `/help` — Show commands

## Deploy
```bash
npm install
npx wrangler deploy
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put QUFLIP_API_KEY
```

Then point your Telegram webhook to `https://<your-domain>/webhook` with `secret_token` matching `TELEGRAM_WEBHOOK_SECRET`.
