# SolScope — Solana token checker

Mobile-first, DexScreener-style Solana token checker with a rug/X safety score. Works in any browser and as a Telegram Mini App (loads `telegram-web-app.js`, calls `ready()`/`expand()`, adopts Telegram dark theme colors, uses the Telegram BackButton, opens links with `openLink`). Deep link: `?startapp=<token address>`.

## Features
- **Home**: Trending (GMGN 1h rank + DexScreener boosts) and New pairs (GMGN trenches + DexScreener latest profiles), with price, 5m/1h/24h change, volume, liquidity, market cap, txns and age. Filters (liquidity, age, hide flagged) and sorting.
- **Search** by name, symbol, token or pair address (DexScreener).
- **Token page**: DexScreener chart embed, stats (price, MC, FDV, liquidity, volume, buys/sells, holders), pairs, socials (X, Telegram, website), copy address, links to DexScreener, GMGN, Solscan, pump.fun.
- **Safety panel**: green / yellow / red score with reasons — mint & freeze authority, honeypot/tax, top-10 holders, dev holdings, LP burned/locked, serial creator, snipers/insiders/bundlers/bots, RugCheck risks, and the X/social check (no X link, renamed handle, handle reused across tokens, tweet by another account, famous unrelated account, low followers). Thresholds mirror the safe-mode trading bot.
- **Watchlist** in `localStorage`.

## Data sources (all server-side, cached 30–60 s)
- DexScreener public API (`api.dexscreener.com`, no key).
- GMGN OpenAPI (`openapi.gmgn.ai`) with GMGN's public test key (same auth as `gmgn-cli` read-only routes). Override with `GMGN_API_KEY`. No private key is used or needed.
- RugCheck public API (`api.rugcheck.xyz`) report summary.

## Run
```
npm start   # PORT defaults to 3000, Node >= 20, no dependencies
```

## Trading (non-custodial)
- Token page has a Buy/Sell panel: SOL presets (0.1 / 0.5 / 1 / custom), sell 25 / 50 / 100%, slippage (Auto or 1–5%), priority fee (Normal / Fast / Turbo), balances, quote (output, minimum, price impact, route), risk warnings, a confirm step, and a Solscan link.
- Wallets: Solana Wallet Adapter (Phantom, Solflare, Wallet Standard wallets such as Backpack), Solana Mobile Wallet Adapter on Android, Phantom deeplinks (connect + signTransaction) and "open in Phantom/Solflare browser" for Telegram and mobile browsers. Keys never leave the user's wallet.
- Backend: Jupiter Swap API (`/swap/v1/quote` + `/swap/v1/swap`), an RPC proxy limited to read/send methods.
- Wallet bundle: `npm run build` (esbuild) writes `public/vendor/wallet.js` (committed).

### Environment
| Var | Default | Purpose |
|---|---|---|
| `SOLANA_RPC_URL` | `https://api.mainnet-beta.solana.com` | RPC for balances, simulate, send |
| `FEE_WALLET` | unset | Public wallet that receives the platform fee. Unset = no fee. |
| `PLATFORM_FEE_BPS` | `50` | 0.5% |
| `JUP_API_BASE` | `https://api.jup.ag/swap/v1` | Jupiter endpoint |
| `JUP_API_KEY` | unset | Optional Jupiter portal key (sent as `x-api-key`) |

| `STATS_TOKEN` | unset | Secret for `GET /api/stats` (send `Authorization: Bearer <token>` or `X-Stats-Token: <token>`). Unset = endpoint returns 404. Also used as the secret for daily visitor-id salts. |

### Anonymous visit stats
- The client (`public/visit.js`) sends one beacon per browser-tab session to `POST /api/visit`, plus a `page` beacon on in-app route changes. The server writes `[visit] {json}` lines: anonymous visitor id (daily-salted HMAC of IP+UA, never the raw IP), kind, route, device (mobile/desktop/telegram, `-pwa` suffix), referrer host, country (from `cf-ipcountry` etc. if present).
- `[trade] {json}` lines are written for successful quote requests and swap-tx builds: side, token mint, SOL size bucket, fee applied. No wallet addresses.
- Bots/crawlers/curl and health checks are skipped.
- `GET /api/stats` returns today's (UTC) in-memory counts; they reset on restart/sleep, logs persist.

**Fee activation:** the fee is collected in SOL into the **wrapped-SOL associated token account** of `FEE_WALLET`. That account must exist; the server checks it on start and every 10 minutes and only adds the fee when it does (`/healthz` shows `fee.enabled`). No Jupiter referral account is needed for the Swap API.
