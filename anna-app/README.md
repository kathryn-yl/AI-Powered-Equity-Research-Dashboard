# Equity Research Workbench (Anna App) v0.2.1

A research workspace for stocks. The Python tool only fetches and scores public data; all analysis runs locally in the app window.

## What runs where

| Part | Where | What it does |
|---|---|---|
| `executas/equity-research/` | Python tool (Executa) | Fetches quotes, price history, quarterly results, analyst ratings and news; scores headline sentiment (VADER + finance lexicon), tags topics, extracts analyst actions |
| `bundle/analytics.js` | App window | Returns, CAGR, volatility, Sharpe, Sortino, max drawdown, historical VaR/CVaR, beta, correlation, SMAs, rolling volatility, RSI; news tone recalculated from user corrections |
| `bundle/charts.js` | App window | Dependency-free SVG charts with hover readout |
| `bundle/app.js` | App window | Watchlist and comparison table, ticker views (Overview, Chart & risk, News, Notes), exports, backup and restore, settings |

## Features

1. **Watchlist and comparison**: sortable table (valuation, growth, street and personal upside, 1Y return, volatility, beta, news tone, status) and relative-performance chart.
2. **Chart & risk**: price with SMA 20/50/200 and rebased benchmark; return/risk statistics for 1M to 5Y; drawdown and rolling-volatility charts.
3. **News workbench**: topic chips, tone filter, search, sort; click a tone tag to correct it; daily tone chart; analyst actions table.
4. **Notes**: thesis, catalysts, risks, own price target, status, conviction, dated journal entries stamped with the price.
5. **Export**: research note (.md), headlines/prices/watchlist (.csv), full backup and restore (.json).

Everything you save stays in Anna app storage and works without fetching again. Fetching new data needs the app to run inside Anna.

## Tool methods

`research_snapshot`, `market_metrics`, `news_signals`, `price_history` and `fundamentals` (new in 0.2.0). Privacy policy: [ANNA-PRIVACY.md](../ANNA-PRIVACY.md).

## Push to Anna (Windows PowerShell)
```powershell
npm i -g @anna-ai/cli
anna-app login --host https://anna.partners
cd anna-app
cd executas\equity-research; uv tool install -e . --force; cd ..\..
anna-app apps push
```
Then publish the tool's new version (0.2.0), cut app version 0.2.0 and submit it for review in the Anna Developer Console.
