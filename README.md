# fintrack

Sven Finance, a personal household finance dashboard built as a PWA. Single `index.html`, no build step (React 18 + Babel standalone + Recharts from cdnjs).

## Features

- **Lenses** Me / Charlotte / Ours on every tab
- **Day and evening** theme, follows the device until you choose, with a bottom bar on phones
- **Dashboard** your life as a landscape with a sun you drag through the years, then what needs a look, the month, milestones
- **Net Worth** assets and liabilities, GBP with live FX, crypto prices, per-asset "Counts toward FI" toggle
- **FIRE** FI number, projection under the Box 3 law adopted in December 2026, Coast FI, AOW and pension bridge model, odds, levers
- **Plans** the big picture to age 95 with switches, 5 year plan, next home, gifts from parents, savings goals
- **Budget** a check whether the month carries every plan, learned categorisation rules, fixed costs, monthly compare
- **Import** one button for ING (own and joint), Revolut, DEGIRO and Trade Republic exports, each file recognised by itself, undo in one tap
- **Bank link** optional live link with ING and Revolut through your own small server, see `bank-link`
- **Portfolio** growth chart, Time Machine, funds opened up into the companies behind them
- **Property, History** today's homes, snapshots and trends
- **Cloud sync** optional Firebase sync, otherwise JSON backup / restore

## How FI progress is counted

Only assets that count toward FI feed the FIRE tab and the dashboard. Property never counts. Savings pots (emergency, travel, tyres) are excluded by default because they are earmarked money; tick "Counts toward FI" on a savings asset to include it. Stocks and crypto count unless unticked.

Coast FI is the pot that, with no new contributions, grows after Box 3 drag into the inflation adjusted FI number at target age.

## Privacy

All data stays in your browser (localStorage key `sven_finance_v1`) unless you enable cloud sync. The code on GitHub contains no financial data.

## Offline

`sw.js` precaches the app, icons and the pinned CDN libraries, so the app opens without a connection after the first visit. Sync, prices and FX need a connection.

## Start-up

The JSX is compiled in the browser once per version and kept in the `fintrack-compiled` cache, so later starts skip Babel.

## Deploy

1. Upload `index.html`, `sw.js`, `manifest.json`, `icon-192.png`, `icon-512.png`
2. Bump `CACHE_VERSION` in `sw.js` on every deploy, otherwise phones keep the old version
