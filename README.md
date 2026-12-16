# AI-Powered Equity Research Dashboard

Enter any stock ticker to get news sentiment, analyst actions and key valuation metrics in one dashboard.

Scrapes the company's news from public RSS feeds, scores it, and combines it with market and
fundamental data from Yahoo Finance. Also includes a CLI that writes CSV/JSON/Markdown reports.

## Setup
```bash
pip install -r requirements.txt
streamlit run app.py              # interactive dashboard at http://localhost:8501
python research.py --days 14      # one-off report into ./reports
```
Edit `USER_AGENT` in `research.py` with your email (SEC requires it for the 8-K feed).

## What it outputs
**Market & valuation** (Yahoo Finance via yfinance): price, market cap, trailing/forward P/E,
PEG, P/S, EV/EBITDA, revenue growth, gross/operating margin, free cash flow, short interest,
52-week range and drawdown, analyst mean/median/high/low target, implied upside, consensus.

**News signals** (scraped): article count and sources, finance-tuned sentiment (VADER + custom
lexicon, recency-weighted with a 3-day half-life), % positive/negative, topic mix (earnings,
analyst actions, China/export controls, leadership, products, customers, trading), analyst
upgrades/downgrades and price targets extracted from headlines, news-volume spikes.

**Charts**: price with SMA50/200 and news events pinned by tone, analyst recommendation trend,
quarterly revenue + gross margin, daily sentiment vs volume, topic breakdown, filterable news feed.

## Extending
- Add feeds to `FEEDS` (any RSS/Atom URL with `{q}`, `{t}` placeholders).
- Tune `TOPICS`, `FINANCE_LEXICON`, `BROKERS` for better tagging.
- Schedule `python research.py` with cron to build a daily history of reports.

## Anna app: Equity Research Workbench

The [`anna-app/`](anna-app/) folder contains this project as an app for [Anna](https://anna.partners). It has the same data pipeline (`research.py`) behind a research workspace whose analysis all runs in the app window:

- **Watchlist and comparison**: a sortable table (valuation, growth, analyst and personal upside, 1Y return, volatility, beta, news tone) and a relative-performance chart.
- **Chart & risk**: price with SMA 20/50/200 and a benchmark overlay; CAGR, Sharpe, Sortino, max drawdown, historical VaR/CVaR, beta, correlation, rolling volatility and RSI for any range.
- **News workbench**: filter headlines by topic and tone, correct any sentiment score, and the weighted tone recalculates.
- **Notes and export**: thesis, catalysts, risks, your own target, a dated journal, and Markdown/CSV/JSON export.

See [`anna-app/README.md`](anna-app/README.md) for the structure and how to push it to Anna, and [ANNA-PRIVACY.md](ANNA-PRIVACY.md) for its privacy policy.

Not investment advice: sentiment is a lexicon score of headlines, not a forecast.
