"""
Equity research news scraper + investment research metrics for any ticker.

Usable two ways:
  * imported by app.py (the Streamlit dashboard)
  * from the command line:  python research.py --ticker NVDA --days 14 --out reports
"""
from __future__ import annotations

import argparse
import json
import re
import time
from dataclasses import dataclass, asdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote_plus

import feedparser
import pandas as pd
import requests
from bs4 import BeautifulSoup
import vaderSentiment.vaderSentiment as _vader
from vaderSentiment.vaderSentiment import SentimentIntensityAnalyzer

# --------------------------------------------------------------------------- #
# Configuration
# --------------------------------------------------------------------------- #
# SEC asks for a descriptive User-Agent with contact info. Put your email here.
USER_AGENT = "anna-equity-research/0.2 (yl6341@columbia.edu)"
HEADERS = {"User-Agent": USER_AGENT}

# RSS feeds are the polite, stable way to "scrape" news: no HTML parsing of
# paywalled pages, and they rarely break. {q} = search query, {t} = ticker.
FEEDS = {
    "Google News": "https://news.google.com/rss/search?q={q}+when:{days}d&hl=en-US&gl=US&ceid=US:en",
    "Yahoo Finance": "https://feeds.finance.yahoo.com/rss/2.0/headline?s={t}&region=US&lang=en-US",
    "Nasdaq": "https://www.nasdaq.com/feed/rssoutbound?symbol={t}",
    "SEC 8-K filings": "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK={t}&type=8-K&dateb=&owner=include&count=20&output=atom",
}

# Topic tagging: first matching topic wins, so order = priority.
TOPICS = {
    "Analyst Action": r"\b(upgrade\w*|downgrade\w*|price target|outperform|underperform|overweight|underweight|initiat\w*|reiterat\w*)\b",
    "Earnings & Guidance": r"\b(earnings|revenue|guidance|outlook|quarter|eps|margin|results|beat|miss)\b",
    "China & Export Controls": r"\b(china|chinese|export|beijing|tariff|smuggl\w*|commerce department|h20|h200)\b",
    "Leadership & Governance": r"\b(ceo|board|resign\w*|appoint\w*|executive|governance|huang|kress|probe|investigation|lawsuit)\b",
    "Products & Tech": r"\b(blackwell|rubin|vera|gpu|chip|gtc|launch|platform|cuda|nvlink|hopper)\b",
    "Customers & Deals": r"\b(deal|partnership|order|contract|hyperscaler|microsoft|meta|amazon|google|oracle|openai|anthropic|data center)\b",
    "Market & Trading": r"\b(shares|stock|rally|selloff|sell-off|market cap|trading|options|short)\b",
}

# Finance-specific words VADER doesn't know (or under-weights).
FINANCE_LEXICON = {
    "beat": 2.0, "beats": 2.0, "tops": 1.5, "surge": 2.0, "surges": 2.0, "soar": 2.2,
    "soars": 2.2, "rally": 1.8, "rallies": 1.8, "upgrade": 2.2, "upgrades": 2.2,
    "outperform": 1.8, "overweight": 1.2, "record": 1.5, "raises": 1.2, "raised": 1.0,
    "miss": -2.0, "misses": -2.0, "plunge": -2.5, "plunges": -2.5, "tumble": -2.0,
    "tumbles": -2.0, "slump": -2.0, "downgrade": -2.2, "downgrades": -2.2,
    "underperform": -1.8, "underweight": -1.2, "cut": -1.2, "cuts": -1.2, "probe": -1.8,
    "investigation": -1.5, "ban": -1.8, "restrictions": -1.2, "lawsuit": -1.8,
    "resigns": -1.5, "selloff": -2.0, "bubble": -1.5, "warns": -1.5,
    "rises": 1.2, "gains": 1.2, "jumps": 1.6, "climbs": 1.2, "rebounds": 1.4,
    "falls": -1.2, "drops": -1.2, "slides": -1.2, "sinks": -1.6, "smuggled": -1.8,
}

BROKERS = [
    "Goldman Sachs", "Morgan Stanley", "JPMorgan", "J.P. Morgan", "Bank of America", "BofA",
    "Citi", "Wells Fargo", "Barclays", "UBS", "Deutsche Bank", "Jefferies", "Bernstein",
    "Evercore", "Wedbush", "Melius", "Truist", "Oppenheimer", "KeyBanc", "Mizuho",
    "Raymond James", "Piper Sandler", "Cantor Fitzgerald", "Needham", "Rosenblatt",
    "BNP Paribas", "HSBC", "Summit Insights", "Bernstein SocGen", "Loop Capital",
]

# VADER treats "despite" as a negation, which flips headlines like
# "...despite export ban" to positive. In news copy it's just a connector.
if "despite" in _vader.NEGATE:
    _vader.NEGATE.remove("despite")
_analyzer = SentimentIntensityAnalyzer()
_analyzer.lexicon.update(FINANCE_LEXICON)


@dataclass
class Article:
    published: datetime
    source: str
    feed: str
    title: str
    summary: str
    url: str
    topic: str = ""
    sentiment: float = 0.0
    tone: str = ""
    broker: str = ""
    action: str = ""
    price_target: float | None = None
    prior_target: float | None = None


# --------------------------------------------------------------------------- #
# Scraping
# --------------------------------------------------------------------------- #
def _clean(html: str) -> str:
    return re.sub(r"\s+", " ", BeautifulSoup(html or "", "html.parser").get_text(" ")).strip()


def _entry_time(entry) -> datetime | None:
    for key in ("published_parsed", "updated_parsed"):
        t = entry.get(key)
        if t:
            return datetime.fromtimestamp(time.mktime(t), tz=timezone.utc)
    return None


def fetch_feed(name: str, url: str, timeout: int = 15) -> list[Article]:
    """Download one RSS/Atom feed and turn it into Article objects."""
    try:
        resp = requests.get(url, headers=HEADERS, timeout=timeout)
        resp.raise_for_status()
    except requests.RequestException as exc:
        print(f"[warn] {name}: {exc}")
        return []
    parsed = feedparser.parse(resp.content)
    out = []
    for e in parsed.entries:
        published = _entry_time(e)
        if not published:
            continue
        title = _clean(e.get("title", ""))
        # Google News appends " - Publisher" to titles; split it off.
        source = name
        src = e.get("source")
        if isinstance(src, dict) and src.get("title"):
            source = src["title"]
        if name == "Google News" and " - " in title:
            title, source = title.rsplit(" - ", 1)
        out.append(Article(
            published=published, source=source, feed=name, title=title,
            summary=_clean(e.get("summary", ""))[:500], url=e.get("link", ""),
        ))
    return out


def scrape_news(ticker: str = "NVDA", company: str = "Nvidia", days: int = 14,
                feeds: list[str] | None = None, cik: str = "0001045810") -> list[Article]:
    """Scrape all selected feeds, de-duplicate, keep the last `days` days."""
    feeds = feeds or list(FEEDS)
    q = quote_plus(f'"{company}" OR {ticker} stock')
    articles: list[Article] = []
    for name in feeds:
        tmpl = FEEDS[name]
        url = tmpl.format(q=q, t=cik if "SEC" in name else ticker, days=days)
        articles += fetch_feed(name, url)

    cutoff = datetime.now(timezone.utc) - timedelta(days=days)
    seen, unique = set(), []
    for a in sorted(articles, key=lambda a: a.published, reverse=True):
        key = re.sub(r"[^a-z0-9]", "", a.title.lower())[:80]
        if a.published < cutoff or key in seen or not a.title:
            continue
        seen.add(key)
        unique.append(enrich(a))
    return unique


# --------------------------------------------------------------------------- #
# Text analytics
# --------------------------------------------------------------------------- #
_PT = re.compile(
    r"(?:price target|target price|PT|target)\D{0,30}?\$\s?(\d{2,4}(?:\.\d{1,2})?)"
    r"(?:\D{0,25}?from\s+\$\s?(\d{2,4}(?:\.\d{1,2})?))?",
    re.I,
)
_ACTION = re.compile(r"\b(upgrade[sd]?|downgrade[sd]?|initiat\w+|reiterat\w+|maintain\w*|raise[sd]?|lift\w*|cut[s]?|lower\w*|boost\w*)\b", re.I)


def enrich(a: Article) -> Article:
    text = f"{a.title}. {a.summary}"
    low = text.lower()

    a.topic = next((t for t, rx in TOPICS.items() if re.search(rx, low)), "Other")

    # Headline carries most of the signal; weight it 2:1 over the summary.
    s_title = _analyzer.polarity_scores(a.title)["compound"]
    s_sum = _analyzer.polarity_scores(a.summary)["compound"] if a.summary else s_title
    a.sentiment = round((2 * s_title + s_sum) / 3, 3)
    a.tone = "Positive" if a.sentiment >= 0.15 else "Negative" if a.sentiment <= -0.15 else "Neutral"

    a.broker = next((b for b in BROKERS if b.lower() in low), "")
    m = _ACTION.search(text)
    if m and (a.broker or "target" in low or "grade" in low):
        word = m.group(1).lower()
        a.action = ("Upgrade" if word.startswith("upgrade") else
                    "Downgrade" if word.startswith("downgrade") else
                    "Target raised" if word.startswith(("raise", "lift", "boost")) else
                    "Target cut" if word.startswith(("cut", "lower")) else
                    "Initiate" if word.startswith("initiat") else "Reiterate")
    pt = _PT.search(text)
    if pt:
        new = float(pt.group(1))
        old = float(pt.group(2)) if pt.group(2) else None
        if 10 <= new <= 5000:  # sanity filter against stray numbers
            a.price_target, a.prior_target = new, old
            if old and a.action in ("", "Reiterate"):
                a.action = "Target raised" if new > old else "Target cut"
    return a


def news_frame(articles: list[Article]) -> pd.DataFrame:
    df = pd.DataFrame([asdict(a) for a in articles])
    if df.empty:
        return pd.DataFrame(columns=list(Article.__dataclass_fields__))
    df["published"] = pd.to_datetime(df["published"], utc=True)
    df["date"] = df["published"].dt.date
    return df


def news_metrics(df: pd.DataFrame, current_price: float | None = None) -> dict:
    """Aggregate the scraped news into research signals."""
    if df.empty:
        return {"articles": 0}
    now = pd.Timestamp.now(tz="UTC")
    age_days = (now - df["published"]).dt.total_seconds() / 86400
    weights = 0.5 ** (age_days / 3)  # recency weighting, 3-day half-life

    daily = df.groupby("date").size()
    last7 = daily.tail(7)
    pts = df.dropna(subset=["price_target"])
    actions = df[df["action"] != ""]

    m = {
        "articles": int(len(df)),
        "sources": int(df["source"].nunique()),
        "sentiment_avg": round(float(df["sentiment"].mean()), 3),
        "sentiment_weighted": round(float((df["sentiment"] * weights).sum() / weights.sum()), 3),
        "pct_positive": round(float((df["tone"] == "Positive").mean() * 100), 1),
        "pct_negative": round(float((df["tone"] == "Negative").mean() * 100), 1),
        "news_volume_today": int(daily.iloc[-1]) if len(daily) else 0,
        "news_volume_7d_avg": round(float(last7.mean()), 1) if len(last7) else 0,
        "top_topic": df["topic"].value_counts().idxmax(),
        "upgrades": int(actions["action"].isin(["Upgrade", "Target raised"]).sum()),
        "downgrades": int(actions["action"].isin(["Downgrade", "Target cut"]).sum()),
        "news_targets_count": int(len(pts)),
        "news_target_median": round(float(pts["price_target"].median()), 2) if len(pts) else None,
    }
    m["volume_spike"] = (round(m["news_volume_today"] / m["news_volume_7d_avg"], 2)
                         if m["news_volume_7d_avg"] else None)
    if current_price and m["news_target_median"]:
        m["news_target_upside_pct"] = round((m["news_target_median"] / current_price - 1) * 100, 1)
    return m


# --------------------------------------------------------------------------- #
# Market / fundamentals (Yahoo Finance via yfinance)
# --------------------------------------------------------------------------- #
def market_metrics(ticker: str = "NVDA") -> dict:
    import yfinance as yf

    t = yf.Ticker(ticker)
    info = {}
    try:
        info = t.info or {}
    except Exception as exc:  # yfinance occasionally fails on .info
        print(f"[warn] info: {exc}")

    def g(k):
        v = info.get(k)
        return None if v in (None, "Infinity", "NaN") else v

    price = g("currentPrice") or g("regularMarketPrice")
    prev = g("previousClose")
    out = {
        "name": g("shortName") or g("longName"),
        "price": price,
        "change_pct": round((price / prev - 1) * 100, 2) if price and prev else None,
        "market_cap": g("marketCap"),
        "high_52w": g("fiftyTwoWeekHigh"),
        "low_52w": g("fiftyTwoWeekLow"),
        "trailing_pe": g("trailingPE"),
        "forward_pe": g("forwardPE"),
        "peg": g("trailingPegRatio") or g("pegRatio"),
        "price_to_sales": g("priceToSalesTrailing12Months"),
        "ev_to_ebitda": g("enterpriseToEbitda"),
        "revenue_growth_pct": round(g("revenueGrowth") * 100, 1) if g("revenueGrowth") is not None else None,
        "gross_margin_pct": round(g("grossMargins") * 100, 1) if g("grossMargins") is not None else None,
        "operating_margin_pct": round(g("operatingMargins") * 100, 1) if g("operatingMargins") is not None else None,
        "free_cash_flow": g("freeCashflow"),
        "dividend_yield_pct": g("dividendYield"),
        "beta": g("beta"),
        "short_pct_float": round(g("shortPercentOfFloat") * 100, 2) if g("shortPercentOfFloat") is not None else None,
        "target_mean": g("targetMeanPrice"),
        "target_median": g("targetMedianPrice"),
        "target_high": g("targetHighPrice"),
        "target_low": g("targetLowPrice"),
        "analyst_count": g("numberOfAnalystOpinions"),
        "recommendation": g("recommendationKey"),
        "recommendation_mean": g("recommendationMean"),  # 1 = strong buy, 5 = sell
    }
    if price and out["target_mean"]:
        out["target_upside_pct"] = round((out["target_mean"] / price - 1) * 100, 1)
    if price and out["high_52w"]:
        out["drawdown_from_high_pct"] = round((price / out["high_52w"] - 1) * 100, 1)
    return out


def price_history(ticker: str = "NVDA", period: str = "6mo") -> pd.DataFrame:
    import yfinance as yf
    h = yf.Ticker(ticker).history(period=period)
    if h.empty:
        return h
    h = h.reset_index()
    h["Date"] = pd.to_datetime(h["Date"], utc=True)
    h["SMA50"] = h["Close"].rolling(50).mean()
    h["SMA200"] = h["Close"].rolling(200).mean()
    return h


def _row(q: pd.DataFrame, *names: str):
    """Find a statement row by any of several labels, ignoring case and spaces."""
    norm = {re.sub(r"[^a-z]", "", str(i).lower()): i for i in q.index}
    for n in names:
        k = norm.get(re.sub(r"[^a-z]", "", n.lower()))
        if k is not None:
            return q.loc[k]
    return None


def quarterly_financials(ticker: str = "NVDA") -> pd.DataFrame:
    import yfinance as yf
    try:
        q = yf.Ticker(ticker).quarterly_income_stmt
    except Exception:
        return pd.DataFrame()
    if q is None or q.empty:
        return pd.DataFrame()
    gross = _row(q, "Gross Profit")
    revenue = _row(q, "Total Revenue", "Operating Revenue", "Revenue")
    if revenue is None and gross is not None:
        cost = _row(q, "Cost Of Revenue", "Reconciled Cost Of Revenue")
        if cost is not None:
            revenue = gross + cost
    found = {"Total Revenue": revenue, "Gross Profit": gross,
             "Net Income": _row(q, "Net Income", "Net Income Common Stockholders"),
             "Diluted EPS": _row(q, "Diluted EPS", "Basic EPS")}
    df = pd.DataFrame({k: v for k, v in found.items() if v is not None}).sort_index()
    if "Total Revenue" in df and "Gross Profit" in df:
        df["Gross Margin %"] = (df["Gross Profit"] / df["Total Revenue"] * 100).round(1)
    if "Total Revenue" in df:
        df["Revenue YoY %"] = (df["Total Revenue"].pct_change(4, fill_method=None) * 100).round(1)
    df.index = pd.to_datetime(df.index).date
    return df


def analyst_ratings(ticker: str = "NVDA") -> pd.DataFrame:
    import yfinance as yf
    try:
        r = yf.Ticker(ticker).recommendations
        return r if r is not None else pd.DataFrame()
    except Exception:
        return pd.DataFrame()


# --------------------------------------------------------------------------- #
# Report output
# --------------------------------------------------------------------------- #
def fmt_big(v):
    if v is None:
        return "n/a"
    for div, suf in ((1e12, "T"), (1e9, "B"), (1e6, "M")):
        if abs(v) >= div:
            return f"${v / div:,.2f}{suf}"
    return f"${v:,.0f}"


def markdown_report(ticker: str, mkt: dict, news: dict, df: pd.DataFrame) -> str:
    def f(v, suffix=""):
        return "n/a" if v is None else f"{v:,.2f}{suffix}" if isinstance(v, float) else f"{v}{suffix}"

    lines = [
        f"# {ticker} research snapshot — {datetime.now():%Y-%m-%d %H:%M}",
        "",
        "## Market & valuation",
        f"- Price: ${f(mkt.get('price'))} ({f(mkt.get('change_pct'), '%')} today)",
        f"- Market cap: {fmt_big(mkt.get('market_cap'))}",
        f"- 52-week range: ${f(mkt.get('low_52w'))} – ${f(mkt.get('high_52w'))} "
        f"(drawdown {f(mkt.get('drawdown_from_high_pct'), '%')})",
        f"- P/E trailing / forward: {f(mkt.get('trailing_pe'))} / {f(mkt.get('forward_pe'))}; PEG {f(mkt.get('peg'))}",
        f"- Revenue growth: {f(mkt.get('revenue_growth_pct'), '%')}; gross margin {f(mkt.get('gross_margin_pct'), '%')}",
        f"- Analyst mean target: ${f(mkt.get('target_mean'))} ({f(mkt.get('target_upside_pct'), '%')} upside), "
        f"{f(mkt.get('analyst_count'))} analysts, consensus '{mkt.get('recommendation')}'",
        "",
        "## News signals",
        f"- {news.get('articles', 0)} articles from {news.get('sources', 0)} sources",
        f"- Sentiment (recency-weighted): {f(news.get('sentiment_weighted'))} "
        f"| {f(news.get('pct_positive'), '%')} positive / {f(news.get('pct_negative'), '%')} negative",
        f"- Analyst actions in news: {news.get('upgrades', 0)} up, {news.get('downgrades', 0)} down",
        f"- Median price target cited in news: ${f(news.get('news_target_median'))}",
        f"- Dominant topic: {news.get('top_topic', 'n/a')}; news volume spike {f(news.get('volume_spike'), 'x')}",
        "",
        "## Latest headlines",
    ]
    for _, r in df.head(15).iterrows():
        lines.append(f"- {r['published']:%b %d} [{r['tone']}] {r['title']} — *{r['source']}*")
    lines += ["", "_Automated research aid, not investment advice._"]
    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser(description="Scrape news and build investment research metrics.")
    ap.add_argument("--ticker", default="NVDA")
    ap.add_argument("--company", default="Nvidia")
    ap.add_argument("--days", type=int, default=14)
    ap.add_argument("--out", default="reports")
    args = ap.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    print(f"Scraping news for {args.ticker}...")
    df = news_frame(scrape_news(args.ticker, args.company, args.days))
    print(f"  {len(df)} articles")
    print("Fetching market data...")
    mkt = market_metrics(args.ticker)
    news = news_metrics(df, mkt.get("price"))

    stamp = datetime.now().strftime("%Y%m%d_%H%M")
    df.to_csv(out / f"{args.ticker}_news_{stamp}.csv", index=False)
    (out / f"{args.ticker}_metrics_{stamp}.json").write_text(
        json.dumps({"market": mkt, "news": news}, indent=2, default=str))
    report = markdown_report(args.ticker, mkt, news, df)
    (out / f"{args.ticker}_report_{stamp}.md").write_text(report)
    print("\n" + report)


if __name__ == "__main__":
    main()
