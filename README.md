# AI-Powered Equity Research Dashboard

Type in any U.S. stock ticker and get a one-page research snapshot: what the news is saying, what analysts are doing, and how the stock is valued.

The app scrapes recent headlines from public RSS feeds, scores their sentiment with a finance-tuned model, pulls out analyst upgrades and price targets, and combines all of it with market and fundamental data from Yahoo Finance. It runs as an interactive **Streamlit** dashboard or as a **command-line** tool that writes reports, and it also ships as an app on [Anna](https://anna.partners).

<!-- Add your Streamlit Community Cloud link here:
**Live demo:** https://YOUR-APP.streamlit.app
-->

## Features

**Market & valuation:** price, market cap, trailing/forward P/E, PEG, P/S, EV/EBITDA, revenue growth, gross and operating margin, free cash flow, short interest, 52-week range and drawdown, analyst target range, implied upside and consensus.

**News signals:** article count by source, recency-weighted sentiment, % positive/negative, topic mix (earnings, analyst actions, China/export controls, leadership, products, customers, trading), analyst upgrades/downgrades and price targets pulled from headlines, and news-volume spikes.

**Charts:** price with SMA 50/200 and news events pinned by tone, analyst recommendation trend, quarterly revenue and gross margin, daily sentiment vs. volume, topic breakdown, and a filterable news feed.

## How it works

| Step | Method |
|---|---|
| News collection | RSS/Atom feeds: Google News, Yahoo Finance, Nasdaq, SEC 8-K filings (`feedparser`, `requests`, `BeautifulSoup`) |
| Sentiment | VADER, extended with a custom financial-news lexicon (e.g. "beat", "downgrade", "plunges", "probe") |
| Weighting | Recency-weighted average with a 3-day half-life, so this week's news counts more than last week's |
| Topic tagging | Keyword rules per topic |
| Analyst actions | Regex extraction of broker, action (upgrade/downgrade/initiate) and price target from headlines |
| Market data | `yfinance`: quotes, fundamentals, price history, analyst ratings |

## Quick start

```bash
git clone https://github.com/kathryn-yl/AI-Powered-Equity-Research-Dashboard.git
cd AI-Powered-Equity-Research-Dashboard
pip install -r requirements.txt

streamlit run app.py                        # dashboard at http://localhost:8501
python research.py --ticker AAPL --days 14  # report files in ./reports
```

Before using the SEC 8-K feed, set `USER_AGENT` in `research.py` to include your email; the SEC requires it.

CLI options: `--ticker` (default `NVDA`), `--company` (name used for the news search), `--days` (lookback), `--out` (output folder). Reports are written as CSV, JSON and Markdown.

## Project structure

```
app.py              Streamlit dashboard
research.py         Data pipeline: feeds, sentiment, topics, analyst actions, yfinance metrics, CLI
requirements.txt
PRIVACY.md          Privacy policy for the Streamlit app
anna-app/           The Anna version (see below)
ANNA-PRIVACY.md     Privacy policy for the Anna app
```

## Extending

- Add feeds to `FEEDS` in `research.py`: any RSS/Atom URL, with `{q}` (search query) and `{t}` (ticker) placeholders.
- Tune `TOPICS`, `FINANCE_LEXICON` and `BROKERS` to improve tagging.
- Schedule `python research.py` (cron or Task Scheduler) to build a daily history of reports.

## Anna app: Equity Research Workbench

[`anna-app/`](anna-app/) turns the same pipeline into a research workspace on [Anna](https://anna.partners). A Python tool fetches and scores the data; all analysis runs in the app window.

<p>
  <img src="anna-app/listing/screenshot-1-watchlist.png" width="49%" alt="Watchlist and comparison">
  <img src="anna-app/listing/screenshot-2-chart-risk.png" width="49%" alt="Chart and risk statistics">
</p>

- **Watchlist and comparison:** sortable table (valuation, growth, analyst and personal upside, 1Y return, volatility, beta, news tone) and a relative-performance chart.
- **Chart & risk:** price with SMA 20/50/200 and a benchmark overlay; CAGR, Sharpe, Sortino, max drawdown, historical VaR/CVaR, beta, correlation, rolling volatility and RSI over any range.
- **News workbench:** filter headlines by topic and tone, correct any sentiment score, and watch the weighted tone recalculate.
- **Notes and export:** thesis, catalysts, risks, your own target, a dated journal, and Markdown/CSV/JSON export.

See [`anna-app/README.md`](anna-app/README.md) for its structure and how to push it to Anna.

## Limitations

- Sentiment is a lexicon score of **headlines**, not full articles, and can misread sarcasm, mixed news or unusual wording. The Anna version lets you correct individual scores for this reason.
- Yahoo Finance data comes through the unofficial `yfinance` library and can have gaps or delays.
- RSS feeds return a limited window of recent articles, so long lookbacks may be incomplete.

**Not investment advice.** This is a research tool; sentiment scores are not forecasts.
