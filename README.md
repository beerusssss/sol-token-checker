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
