"""Equity Research Executa for Anna.

Speaks Executa JSON-RPC 2.0 over stdin/stdout (initialize, describe,
health, invoke) and exposes five tools built on research.py. They only fetch and score data;
the app window does the analysis (indicators, comparisons, overrides) locally.

  research_snapshot     market + valuation metrics, news signals, latest headlines
  market_metrics        price, valuation, margins, analyst targets
  news_signals          scraped headlines with sentiment, topics, analyst actions
  price_history         daily adjusted closes and volume, plus a benchmark series
  fundamentals          quarterly income statement and analyst rating counts

Test locally:
    anna-app executa dev --describe
    anna-app executa dev --invoke research_snapshot --args '{"ticker":"NVDA"}'
"""
from __future__ import annotations

import contextlib
import io
import json
import math
import sys
from datetime import datetime, timezone
from typing import Any

VERSION = "0.2.1"
TOOL_ID = "tool-kathy-equity-research-ntx4rhmj"  # must match the tool_id Anna assigned
DISCLAIMER = ("Automated research aid built from public news feeds and Yahoo Finance data. "
              "Sentiment is keyword-based. Not investment advice.")

_TICKER = {"name": "ticker", "type": "string", "required": True,
           "description": "Stock ticker, e.g. NVDA, AAPL, TSM, 2330.TW"}
_DAYS = {"name": "days", "type": "integer", "required": False, "default": 7,
         "description": "News lookback in days, 1 to 30. Default 7."}
_PERIOD = {"name": "period", "type": "string", "required": False, "default": "2y",
           "description": "History length: 6mo, 1y, 2y or 5y. Default 2y."}
_BENCH = {"name": "benchmark", "type": "string", "required": False, "default": "SPY",
          "description": "Benchmark ticker for beta/correlation. Default SPY; empty string to skip."}
_COMPANY = {"name": "company", "type": "string", "required": False,
            "description": "Optional company name to improve the news search."}

# Describe result in Anna's protocol shape: parameters[] is a list of
# {name, type, description, required}, not a JSON Schema object.
MANIFEST: dict[str, Any] = {
    "name": TOOL_ID,
    "display_name": "Equity Research",
    "version": VERSION,
    "description": "News sentiment, analyst actions and valuation metrics for any stock ticker.",
    "author": "Equity Research",
    "tools": [
        {
            "name": "research_snapshot",
            "description": ("One-call research snapshot for a stock: price and valuation (P/E, PEG, "
                            "margins, growth), analyst consensus and target upside, news sentiment, "
                            "topic mix, analyst upgrades/downgrades found in the news, and the latest "
                            "headlines with links."),
            "parameters": [_TICKER, _DAYS, _COMPANY],
            "timeout": 120,
        },
        {
            "name": "market_metrics",
            "description": "Price, market cap, valuation ratios, margins, growth and analyst price targets for a stock.",
            "parameters": [_TICKER],
            "timeout": 90,
        },
        {
            "name": "news_signals",
            "description": ("Recent headlines for a stock, each scored for sentiment and tagged by topic, "
                            "plus aggregate news signals and analyst actions detected in headlines."),
            "parameters": [_TICKER, _DAYS, _COMPANY],
            "timeout": 120,
        },
        {
            "name": "price_history",
            "description": ("Daily adjusted closing prices and volume for a stock, plus the same series "
                            "for a benchmark (default SPY), for charting and return/risk analysis."),
            "parameters": [_TICKER, _PERIOD, _BENCH],
            "timeout": 90,
        },
        {
            "name": "fundamentals",
            "description": ("Quarterly revenue, gross profit, net income, diluted EPS, gross margin and "
                            "revenue YoY growth, plus monthly analyst rating counts (strong buy to sell)."),
            "parameters": [_TICKER],
            "timeout": 90,
        },
    ],
    "runtime": {"type": "uv", "min_version": "0.1.0"},
}

MAX_HEADLINES = 40
PERIODS = ("6mo", "1y", "2y", "5y")
DEFAULT_FEEDS = ["Google News", "Yahoo Finance", "Nasdaq"]  # SEC feed is NVIDIA-specific


def _clean(v: Any) -> Any:
    """Make values JSON-safe (NaN -> None, numpy/pandas scalars -> python)."""
    if isinstance(v, dict):
        return {k: _clean(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_clean(x) for x in v]
    if hasattr(v, "item") and not isinstance(v, (str, bytes)):
        with contextlib.suppress(Exception):
            v = v.item()
    if isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
        return None
    if isinstance(v, (str, int, float, bool)) or v is None:
        return v
    return str(v)


def _quiet(fn, *a, **kw):
    """Run fn without letting library prints corrupt the JSON-RPC stdout stream."""
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        out = fn(*a, **kw)
    if buf.getvalue():
        sys.stderr.write(buf.getvalue())
    return out


def _args(args: dict[str, Any]) -> tuple[str, int, str]:
    ticker = str(args.get("ticker", "")).strip().upper()
    if not ticker:
        raise ValueError("ticker is required")
    days = int(args.get("days") or 7)
    days = max(1, min(30, days))
    return ticker, days, str(args.get("company") or "").strip()


def _market(ticker: str) -> dict[str, Any]:
    import research as R
    return _quiet(R.market_metrics, ticker)


def _news(ticker: str, days: int, company: str, price: float | None, name: str | None):
    import research as R
    arts = _quiet(R.scrape_news, ticker, company or name or ticker, days, DEFAULT_FEEDS)
    df = R.news_frame(arts)
    metrics = R.news_metrics(df, price)
    headlines, actions = [], []
    for _, r in df.head(MAX_HEADLINES).iterrows():
        headlines.append({"date": r["published"].strftime("%Y-%m-%d"), "title": r["title"],
                          "source": r["source"], "topic": r["topic"], "tone": r["tone"],
                          "sentiment": r["sentiment"], "url": r["url"]})
    if not df.empty:
        acts = df[(df["action"] != "") | df["price_target"].notna()]
        for _, r in acts.head(10).iterrows():
            actions.append({"date": r["published"].strftime("%Y-%m-%d"), "broker": r["broker"] or None,
                            "action": r["action"] or None, "price_target": r["price_target"],
                            "prior_target": r["prior_target"], "headline": r["title"]})
    return metrics, headlines, actions


def _series(ticker: str, period: str) -> dict[str, Any]:
    import research as R
    h = _quiet(R.price_history, ticker, period)
    if h is None or h.empty:
        return {"ticker": ticker, "dates": [], "close": [], "volume": []}
    return {"ticker": ticker,
            "dates": [d.strftime("%Y-%m-%d") for d in h["Date"]],
            "close": [round(float(x), 4) for x in h["Close"]],
            "volume": [int(x) if x == x else None for x in h["Volume"]]}


def _prices(args: dict[str, Any]) -> dict[str, Any]:
    ticker, _, _ = _args(args)
    period = str(args.get("period") or "2y")
    if period not in PERIODS:
        raise ValueError(f"period must be one of {', '.join(PERIODS)}")
    bench = str(args.get("benchmark", "SPY") or "").strip().upper()
    out = {"ticker": ticker, "period": period, **_series(ticker, period)}
    if not out["dates"]:
        raise ValueError(f"no price history found for {ticker}")
    out["benchmark"] = _series(bench, period) if bench and bench != ticker else None
    return out


def _fundamentals(ticker: str) -> dict[str, Any]:
    import research as R
    q = _quiet(R.quarterly_financials, ticker)
    quarters = [{"quarter": str(idx), **{k: r[k] for k in q.columns}} for idx, r in q.iterrows()]
    ratings = []
    r = _quiet(R.analyst_ratings, ticker)
    if r is not None and not r.empty:
        cols = [c for c in ("period", "strongBuy", "buy", "hold", "sell", "strongSell") if c in r.columns]
        ratings = r[cols].to_dict("records")
    return {"ticker": ticker, "quarters": quarters, "ratings": ratings}


def invoke(method: str, args: dict[str, Any]) -> dict[str, Any]:
    try:
        if method == "market_metrics":
            ticker, _, _ = _args(args)
            data = {"ticker": ticker, "market": _market(ticker)}
        elif method == "news_signals":
            ticker, days, company = _args(args)
            m, h, a = _news(ticker, days, company, None, None)
            data = {"ticker": ticker, "days": days, "news_signals": m, "analyst_actions_in_news": a,
                    "headlines": h}
        elif method == "research_snapshot":
            ticker, days, company = _args(args)
            mkt = _market(ticker)
            m, h, a = _news(ticker, days, company, mkt.get("price"), mkt.get("name"))
            data = {"ticker": ticker, "company": mkt.get("name"), "days": days, "market": mkt,
                    "news_signals": m, "analyst_actions_in_news": a, "headlines": h}
        elif method == "price_history":
            data = _prices(args)
        elif method == "fundamentals":
            ticker, _, _ = _args(args)
            data = _fundamentals(ticker)
        else:
            return {"success": False, "tool": method, "error": f"unknown tool: {method}"}
        data["disclaimer"] = DISCLAIMER
        return {"success": True, "tool": method, "data": _clean(data)}
    except Exception as e:  # noqa: BLE001
        return {"success": False, "tool": method, "error": f"{type(e).__name__}: {e}"}


def _write(envelope: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(envelope) + "\n")
    sys.stdout.flush()


def _dispatch(env: dict[str, Any]) -> None:
    method, rid = env.get("method"), env.get("id")
    try:
        if method == "initialize":
            p = env.get("params", {}) or {}
            result = {"protocolVersion": p.get("protocolVersion", "2.0"),
                      "client_capabilities": {},
                      "server_info": {"name": TOOL_ID, "version": VERSION}}
        elif method == "describe":
            result = MANIFEST
        elif method == "health":
            result = {"status": "healthy", "timestamp": datetime.now(timezone.utc).isoformat(),
                      "version": VERSION, "tools_count": len(MANIFEST["tools"])}
        elif method == "invoke":
            p = env.get("params", {}) or {}
            result = invoke(p.get("tool", ""), p.get("arguments", {}) or {})
        else:
            raise ValueError(f"unknown rpc: {method}")
        if rid is not None:
            _write({"jsonrpc": "2.0", "id": rid, "result": result})
    except Exception as e:  # noqa: BLE001
        if rid is not None:
            _write({"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": str(e)}})


def main() -> None:
    for line in sys.stdin:
        line = line.strip()
        if line:
            try:
                _dispatch(json.loads(line))
            except json.JSONDecodeError as e:
                _write({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": str(e)}})


if __name__ == "__main__":
    main()
