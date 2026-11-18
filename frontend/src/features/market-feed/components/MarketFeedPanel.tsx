"use client";

import { useEffect, useMemo, useState } from "react";
import { BinanceSocket } from "../core/BinanceSocket";
import { OrderBookEngine } from "../core/OrderBookEngine";
import type { DepthLevel, Ticker, Trade } from "../core/types";
import { useMarketFeed } from "../store/useMarketStore";
import { BINANCE_ENDPOINTS } from "../config/endpoints";
import styles from "./market-feed.module.css";

function SourceBadge() {
  return <span className="market-source" title="Prices and order book shown are public reference data from Binance. They are not liquidity on this platform.">Market data: Binance (reference feed)</span>;
}

export function MarketFeedPanel({ pair }: { pair: string }) {
  const setFeed = useMarketFeed((state) => state.setFeed);
  const [book, setBook] = useState<{ bids: DepthLevel[]; asks: DepthLevel[] }>({ bids: [], asks: [] });
  const [trades, setTrades] = useState<Trade[]>([]);
  const [ticker, setTicker] = useState<Ticker | null>(null);
  const [status, setStatus] = useState("connecting");
  const [liveEnabled, setLiveEnabled] = useState(true);
  const engine = useMemo(() => new OrderBookEngine(), []);
  useEffect(() => {
    if (!liveEnabled) {
      setStatus("paused");
      setBook({ bids: [], asks: [] });
      setTrades([]);
      setTicker(null);
      setFeed({ connection: "offline", bids: [], asks: [], trades: [], ticker: null });
      return;
    }
    let active = true;
    engine.reset();
    setStatus("connecting");
    setBook({ bids: [], asks: [] });
    setTrades([]);
    setTicker(null);
    const fetchSnapshot = async () => {
      for (const host of BINANCE_ENDPOINTS.rest) {
        try {
          const response = await fetch(`${host}/api/v3/depth?symbol=${pair.toUpperCase()}&limit=1000`);
          if (!response.ok) continue;
          return await response.json() as { lastUpdateId: number; bids: string[][]; asks: string[][] };
        } catch { /* try the configured fallback host */ }
      }
      throw new Error("snapshot unavailable");
    };
    const applySnapshot = async (socket: BinanceSocket) => {
      try {
        const snapshot = await fetchSnapshot();
        if (!active) return;
        engine.applySnapshot({ lastUpdateId: snapshot.lastUpdateId, bids: snapshot.bids.map(([price, quantity]) => ({ price, quantity })), asks: snapshot.asks.map(([price, quantity]) => ({ price, quantity })) });
        setStatus("syncing");
        socket.setDepthReady();
      } catch {
        if (active) setStatus("offline");
      }
    };
    const socket = new BinanceSocket({
      symbol: pair,
      onStateChange: (state) => setStatus(state),
      onDepth: (diff) => {
        const result = engine.applyDiff(diff);
        if (result === "resync") {
          engine.reset();
          socket.setDepthReady(false);
          setBook({ bids: [], asks: [] });
          setStatus("resyncing");
          void applySnapshot(socket);
          return;
        }
        if (result === "applied") {
          setBook({ bids: engine.getLevels("bid").slice(0, 25), asks: engine.getLevels("ask").slice(0, 25) });
          setStatus("live");
        }
      },
      onTrade: (trade) => setTrades((previous) => [trade, ...previous].slice(0, 50)),
      onTicker: (next) => setTicker(next),
    });
    socket.connect();
    void applySnapshot(socket);
    return () => { active = false; socket.close(); };
  }, [engine, liveEnabled, pair, setFeed]);
  useEffect(() => { setFeed({ pair, connection: status === "live" ? "live" : status as never, bids: book.bids, asks: book.asks, trades, ticker }); }, [book, pair, setFeed, status, ticker, trades]);
  const mid = ticker?.lastPrice ?? "—";
  return <section className={styles.panel} aria-label={`${pair} live market feed`}>
    <div className={styles.head}><div><span className={styles.pair}>{pair.slice(0, -4)} / {pair.slice(-4)}</span><strong>{ticker?.lastPrice ?? "—"}</strong><span className={ticker?.priceChangePercent.startsWith("-") ? "negative" : "positive"}>{ticker?.priceChangePercent ?? "—"}%</span></div><div className={styles.meta}><span className={`${styles.status} ${status === "live" ? styles.live : ""}`}>{status === "live" ? "Live" : status}</span><SourceBadge /><button className={styles.feedToggle} type="button" onClick={() => setLiveEnabled((enabled) => !enabled)} aria-pressed={liveEnabled}>{liveEnabled ? "Pause live feed" : "Resume live feed"}</button></div></div>
    <div className={styles.ticker}><span>24h high <b>{ticker?.highPrice ?? "—"}</b></span><span>24h low <b>{ticker?.lowPrice ?? "—"}</b></span><span>Volume <b>{ticker?.volume ?? "—"}</b></span></div>
    <div className={styles.grid}><div><div className={styles.columnHead}><span>Price (USDT)</span><span>Amount</span><span>Total</span></div>{book.asks.slice().reverse().map((level) => <button className={`${styles.row} ${styles.ask}`} key={`ask-${level.price}`} onClick={() => window.dispatchEvent(new CustomEvent("market-feed:select-price", { detail: { price: level.price } }))}><span>{level.price}</span><span>{level.quantity}</span><span>Trade</span></button>)}<div className={styles.mid}>{mid} <small>spread reference</small></div>{book.bids.map((level) => <button className={`${styles.row} ${styles.bid}`} key={`bid-${level.price}`} onClick={() => window.dispatchEvent(new CustomEvent("market-feed:select-price", { detail: { price: level.price } }))}><span>{level.price}</span><span>{level.quantity}</span><span>Trade</span></button>)}</div><div><div className={styles.columnHead}><span>Price</span><span>Amount</span><span>Time</span></div>{trades.map((trade) => <div className={styles.row} key={trade.tradeId}><span className={trade.buyerIsMaker ? "negative" : "positive"}>{trade.price}</span><span>{trade.quantity}</span><span>{new Date(trade.eventTime).toLocaleTimeString()}</span></div>)}{trades.length === 0 && <p className={styles.empty}>Waiting for public trades…</p>}</div></div>
  </section>;
}
