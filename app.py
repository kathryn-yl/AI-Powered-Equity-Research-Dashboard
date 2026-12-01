"""
AI-powered equity research dashboard: enter any ticker to scrape its news
and see key investment research metrics.
Run:  streamlit run app.py
"""
import json
from datetime import datetime

import pandas as pd
import plotly.express as px
import plotly.graph_objects as go
import streamlit as st

import research as R

st.set_page_config(page_title="AI-Powered Equity Research Dashboard", page_icon="📈", layout="wide")

# ----------------------------- Sidebar ------------------------------------- #
with st.sidebar:
    st.header("Settings")
    ticker = st.text_input("Ticker", "NVDA", help="Any US-listed stock, e.g. AAPL, MSFT, TSLA").upper().strip()
    company = st.text_input("Company name (optional)", "",
                            help="Used for the news search. Leave blank to fill it in automatically.").strip()
    days = st.slider("News lookback (days)", 1, 30, 14)
    feeds = st.multiselect("News sources", list(R.FEEDS), default=["Google News", "Yahoo Finance", "Nasdaq"])
    period = st.selectbox("Price history", ["1mo", "3mo", "6mo", "1y", "2y"], index=2)
    if st.button("🔄 Refresh now", use_container_width=True):
        st.cache_data.clear()
    st.caption("Data is cached for 15 minutes. Market data from Yahoo Finance via yfinance; "
               "news from public RSS feeds.")


# ----------------------------- Data ---------------------------------------- #
@st.cache_data(ttl=900, show_spinner=False)
def load(ticker, company, days, feeds, period):
    mkt = R.market_metrics(ticker)
    name = company or mkt.get("name") or ticker  # auto-fill company name from Yahoo
    df = R.news_frame(R.scrape_news(ticker, name, days, feeds))
    hist = R.price_history(ticker, period)
    fin = R.quarterly_financials(ticker)
    recs = R.analyst_ratings(ticker)
    return df, mkt, hist, fin, recs


if not ticker:
    st.title("AI-Powered Equity Research Dashboard")
    st.info("Enter a stock ticker in the sidebar to get started.")
    st.stop()

with st.spinner(f"Scraping news and pulling market data for {ticker}…"):
    df, mkt, hist, fin, recs = load(ticker, company, days, tuple(feeds), period)
news = R.news_metrics(df, mkt.get("price"))


def fmt(v, pre="", suf="", nd=2):
    return "—" if v is None else f"{pre}{v:,.{nd}f}{suf}"


# ----------------------------- Header -------------------------------------- #
st.title("AI-Powered Equity Research Dashboard")
st.header(f"{mkt.get('name') or company or ticker} ({ticker})", divider="gray")
st.caption(f"Updated {datetime.now():%b %d, %Y %H:%M} · {news.get('articles', 0)} articles from "
           f"{news.get('sources', 0)} sources over the last {days} days · Not investment advice")

# ----------------------------- KPI rows ------------------------------------ #
st.subheader("Market & valuation")
c = st.columns(6)
c[0].metric("Price", fmt(mkt.get("price"), "$"), fmt(mkt.get("change_pct"), suf="%"))
c[1].metric("Market cap", R.fmt_big(mkt.get("market_cap")))
c[2].metric("Forward P/E", fmt(mkt.get("forward_pe"), suf="×", nd=1),
            f"trailing {fmt(mkt.get('trailing_pe'), nd=1)}", delta_color="off")
c[3].metric("Analyst mean target", fmt(mkt.get("target_mean"), "$"),
            fmt(mkt.get("target_upside_pct"), suf="% upside", nd=1))
c[4].metric("From 52-wk high", fmt(mkt.get("drawdown_from_high_pct"), suf="%", nd=1),
            f"low ${fmt(mkt.get('low_52w'))}", delta_color="off")
c[5].metric("Consensus", (mkt.get("recommendation") or "—").replace("_", " ").title(),
            f"{mkt.get('analyst_count') or '—'} analysts", delta_color="off")

c = st.columns(6)
c[0].metric("Revenue growth (y/y)", fmt(mkt.get("revenue_growth_pct"), suf="%", nd=1))
c[1].metric("Gross margin", fmt(mkt.get("gross_margin_pct"), suf="%", nd=1))
c[2].metric("Operating margin", fmt(mkt.get("operating_margin_pct"), suf="%", nd=1))
c[3].metric("Free cash flow", R.fmt_big(mkt.get("free_cash_flow")))
c[4].metric("PEG ratio", fmt(mkt.get("peg")))
c[5].metric("Short % of float", fmt(mkt.get("short_pct_float"), suf="%"))

st.subheader("News signals")
c = st.columns(6)
sw = news.get("sentiment_weighted")
c[0].metric("News sentiment", fmt(sw), "bullish" if (sw or 0) > 0.05 else "bearish" if (sw or 0) < -0.05 else "neutral",
            delta_color="normal" if (sw or 0) >= 0 else "inverse")
c[1].metric("Positive / negative", f"{fmt(news.get('pct_positive'), nd=0)}% / {fmt(news.get('pct_negative'), nd=0)}%")
c[2].metric("Analyst actions (news)", f"{news.get('upgrades', 0)} ↑ / {news.get('downgrades', 0)} ↓")
c[3].metric("Median target in news", fmt(news.get("news_target_median"), "$"),
            fmt(news.get("news_target_upside_pct"), suf="% vs price", nd=1))
c[4].metric("News volume today", news.get("news_volume_today", 0),
            f"{fmt(news.get('volume_spike'), suf='× 7d avg')}", delta_color="off")
c[5].metric("Dominant topic", news.get("top_topic", "—"))

st.divider()

# ----------------------------- Price chart --------------------------------- #
left, right = st.columns([3, 2])
with left:
    st.subheader("Price with news events")
    if hist.empty:
        st.info("No price history returned.")
    else:
        fig = go.Figure()
        fig.add_trace(go.Scatter(x=hist["Date"], y=hist["Close"], name="Close", line=dict(width=2)))
        for col, dash in (("SMA50", "dot"), ("SMA200", "dash")):
            if hist[col].notna().any():
                fig.add_trace(go.Scatter(x=hist["Date"], y=hist[col], name=col, line=dict(width=1, dash=dash)))
        if not df.empty:
            # Pin each headline to that day's close, colored by tone.
            px_by_day = hist.set_index(hist["Date"].dt.date)["Close"]
            ev = df[df["date"].isin(px_by_day.index)].copy()
            ev["y"] = ev["date"].map(px_by_day)
            colors = {"Positive": "#2e9e5b", "Negative": "#d64545", "Neutral": "#999999"}
            for tone, g in ev.groupby("tone"):
                fig.add_trace(go.Scatter(
                    x=pd.to_datetime(g["date"]), y=g["y"], mode="markers", name=f"{tone} news",
                    marker=dict(size=9, color=colors[tone], line=dict(width=1, color="white")),
                    text=g["title"], hovertemplate="%{x|%b %d}<br>%{text}<extra></extra>"))
        if mkt.get("target_mean"):
            fig.add_hline(y=mkt["target_mean"], line_dash="dot", annotation_text="Mean target")
        fig.update_layout(height=420, margin=dict(l=10, r=10, t=10, b=10), hovermode="closest",
                          legend=dict(orientation="h", y=-0.15))
        st.plotly_chart(fig, use_container_width=True)

with right:
    st.subheader("Analyst recommendations")
    if recs.empty:
        st.info("No recommendation data returned.")
    else:
        cols = [c_ for c_ in ["strongBuy", "buy", "hold", "sell", "strongSell"] if c_ in recs]
        r = recs.copy()
        r["period"] = r.get("period", pd.Series(range(len(r))).astype(str))
        long = r.melt(id_vars="period", value_vars=cols, var_name="rating", value_name="count")
        fig = px.bar(long, x="period", y="count", color="rating", barmode="stack",
                     color_discrete_map={"strongBuy": "#1b7a43", "buy": "#4cb873", "hold": "#c9c9c9",
                                         "sell": "#e58a8a", "strongSell": "#b52a2a"})
        fig.update_layout(height=420, margin=dict(l=10, r=10, t=10, b=10), xaxis_title="Months ago (0 = now)")
        st.plotly_chart(fig, use_container_width=True)

# ----------------------------- Fundamentals & sentiment -------------------- #
left, right = st.columns(2)
with left:
    st.subheader("Quarterly revenue & gross margin")
    if fin.empty or "Total Revenue" not in fin:
        st.info("No quarterly financials returned.")
    else:
        f = fin.reset_index(names="Quarter")
        fig = go.Figure()
        fig.add_bar(x=f["Quarter"].astype(str), y=f["Total Revenue"] / 1e9, name="Revenue ($B)")
        if "Gross Margin %" in f:
            fig.add_trace(go.Scatter(x=f["Quarter"].astype(str), y=f["Gross Margin %"], name="Gross margin %",
                                     yaxis="y2", mode="lines+markers"))
        fig.update_layout(height=360, margin=dict(l=10, r=10, t=10, b=10),
                          yaxis=dict(title="$B"), yaxis2=dict(title="%", overlaying="y", side="right"),
                          legend=dict(orientation="h", y=-0.2))
        st.plotly_chart(fig, use_container_width=True)

with right:
    st.subheader("Daily news sentiment & volume")
    if df.empty:
        st.info("No articles found.")
    else:
        d = df.groupby("date").agg(sentiment=("sentiment", "mean"), articles=("title", "count")).reset_index()
        fig = go.Figure()
        fig.add_bar(x=d["date"], y=d["articles"], name="Articles", opacity=0.35, yaxis="y2")
        fig.add_trace(go.Scatter(x=d["date"], y=d["sentiment"], name="Avg sentiment", mode="lines+markers"))
        fig.add_hline(y=0, line_color="gray", line_width=1)
        fig.update_layout(height=360, margin=dict(l=10, r=10, t=10, b=10),
                          yaxis=dict(title="Sentiment (−1 to 1)", range=[-1, 1]),
                          yaxis2=dict(title="Articles", overlaying="y", side="right"),
                          legend=dict(orientation="h", y=-0.2))
        st.plotly_chart(fig, use_container_width=True)

left, right = st.columns(2)
with left:
    st.subheader("What the news is about")
    if not df.empty:
        t = df.groupby(["topic", "tone"]).size().reset_index(name="articles")
        fig = px.bar(t, y="topic", x="articles", color="tone", orientation="h",
                     color_discrete_map={"Positive": "#2e9e5b", "Negative": "#d64545", "Neutral": "#bbbbbb"})
        fig.update_layout(height=340, margin=dict(l=10, r=10, t=10, b=10), yaxis_title=None)
        st.plotly_chart(fig, use_container_width=True)
with right:
    st.subheader("Analyst actions found in news")
    acts = df[(df["action"] != "") | df["price_target"].notna()] if not df.empty else df
    if acts.empty:
        st.info("No analyst actions or price targets detected in headlines.")
    else:
        st.dataframe(acts[["published", "broker", "action", "price_target", "prior_target", "title"]]
                     .rename(columns=str.title), hide_index=True, use_container_width=True, height=340,
                     column_config={"Published": st.column_config.DatetimeColumn(format="MMM D"),
                                    "Price_Target": st.column_config.NumberColumn("Target", format="$%.0f"),
                                    "Prior_Target": st.column_config.NumberColumn("Prior", format="$%.0f")})

# ----------------------------- News feed ----------------------------------- #
st.subheader("News feed")
if df.empty:
    st.info("No articles found. Try a longer lookback or more sources.")
else:
    fc = st.columns(3)
    topic_f = fc[0].multiselect("Topic", sorted(df["topic"].unique()))
    tone_f = fc[1].multiselect("Tone", ["Positive", "Neutral", "Negative"])
    text_f = fc[2].text_input("Search headlines")
    v = df
    if topic_f:
        v = v[v["topic"].isin(topic_f)]
    if tone_f:
        v = v[v["tone"].isin(tone_f)]
    if text_f:
        v = v[v["title"].str.contains(text_f, case=False, na=False)]
    st.dataframe(v[["published", "source", "topic", "tone", "sentiment", "title", "url"]],
                 hide_index=True, use_container_width=True, height=420,
                 column_config={"published": st.column_config.DatetimeColumn("Date", format="MMM D, HH:mm"),
                                "sentiment": st.column_config.ProgressColumn("Score", min_value=-1, max_value=1, format="%.2f"),
                                "url": st.column_config.LinkColumn("Link", display_text="open")})

# ----------------------------- Exports ------------------------------------- #
st.divider()
e = st.columns(3)
e[0].download_button("⬇ News (CSV)", df.to_csv(index=False), f"{ticker}_news.csv", "text/csv")
e[1].download_button("⬇ Metrics (JSON)", json.dumps({"market": mkt, "news": news}, indent=2, default=str),
                     f"{ticker}_metrics.json", "application/json")
e[2].download_button("⬇ Report (Markdown)", R.markdown_report(ticker, mkt, news, df),
                     f"{ticker}_report.md", "text/markdown")
st.caption("Automated research aid. Sentiment is a lexicon score of headlines, not a forecast. "
           "Verify figures against company filings before acting on them.")
