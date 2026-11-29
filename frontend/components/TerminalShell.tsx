"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import {
  Bell, ChevronDown, CircleHelp, Command, Menu, Plus, Search, Settings,
  SlidersHorizontal, Star, Wallet,
} from "lucide-react";
import { CandlestickSeries, ColorType, createChart, type IChartApi, type ISeriesApi, type Time } from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { BRAND } from "../config/brand";
import { AuthPage, EarnPage, FuturesPage, MarketsPage, P2PPage, WalletPage } from "./ProductPages";

const navItems = ["Markets", "Trade", "Futures", "P2P", "Earn", "Wallet"];
const watchlist = [
  ["BTC / USDT", "68,420.10", "+2.84%", "up"], ["ETH / USDT", "3,482.76", "+1.26%", "up"],
  ["SOL / USDT", "174.20", "-0.48%", "down"], ["NVDA / USD", "142.61", "+0.71%", "up"],
] as const;
const orderBook = [
  ["68,452.80", "0.018", "ask"], ["68,448.10", "0.074", "ask"], ["68,441.60", "0.221", "ask"],
  ["68,436.20", "0.094", "ask"], ["68,428.90", "0.160", "ask"], ["68,420.10", "—", "mid"],
  ["68,414.80", "0.312", "bid"], ["68,409.40", "0.086", "bid"], ["68,402.10", "0.190", "bid"],
  ["68,395.70", "0.421", "bid"], ["68,388.20", "0.116", "bid"],
] as const;

const orderSchema = z.object({
  price: z.number().positive("Enter a valid price"),
  amount: z.number().positive("Enter an amount greater than zero"),
});
type OrderValues = z.infer<typeof orderSchema>;

function Chart() {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  useEffect(() => {
    if (!containerRef.current) return;
    const chart = createChart(containerRef.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#8e978f", fontFamily: "DM Mono" },
      grid: { vertLines: { color: "#202923" }, horzLines: { color: "#26302a" } },
      rightPriceScale: { borderColor: "#2a332e" }, timeScale: { borderColor: "#2a332e", timeVisible: true },
      crosshair: { vertLine: { color: "#647260" }, horzLine: { color: "#647260" } },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#3fd0a0", downColor: "#f0584b", borderVisible: false,
      wickUpColor: "#3fd0a0", wickDownColor: "#f0584b",
    });
    const start = Math.floor(Date.now() / 1000) - 60 * 60 * 42;
    const candles = Array.from({ length: 42 }, (_, index) => {
      const base = 66000 + index * 58 + Math.sin(index / 2.8) * 820;
      const open = base + Math.sin(index) * 120;
      const close = base + Math.cos(index * 1.7) * 190;
      return { time: (start + index * 3600) as Time, open, high: Math.max(open, close) + 260, low: Math.min(open, close) - 240, close };
    });
    series.setData(candles);
    chart.timeScale().fitContent();
    chartRef.current = chart; seriesRef.current = series;
    return () => chart.remove();
  }, []);
  return <div ref={containerRef} className="real-chart" aria-label="BTC USDT candlestick chart demo" />;
}

export function TerminalShell() {
  const [activePage, setActivePage] = useState("Trade");
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [orderType, setOrderType] = useState<"LIMIT" | "MARKET">("LIMIT");
  const [percentage, setPercentage] = useState(25);
  const [notice, setNotice] = useState("");
  const [noticeType, setNoticeType] = useState<"info" | "error">("info");
  const [chartView, setChartView] = useState<"Candles" | "Depth">("Candles");
  const [showIndicators, setShowIndicators] = useState(false);
  const [showCompare, setShowCompare] = useState(false);
  const [orderBookView, setOrderBookView] = useState<"Depth" | "Trades">("Depth");
  const [openOrders, setOpenOrders] = useState<Array<OrderValues & { id: number; side: string }>>([]);
  const { register, handleSubmit, setValue, watch, formState: { errors } } = useForm<OrderValues>({
    resolver: zodResolver(orderSchema), defaultValues: { price: 68420.1, amount: 0 },
  });
  const price = watch("price") || 0;
  const amount = watch("amount") || 0;
  const estimatedTotal = price * amount;
  useEffect(() => {
    const selectPrice = (event: Event) => {
      const customEvent = event as CustomEvent<{ price?: string }>;
      if (customEvent.detail?.price) {
        setValue("price", Number(customEvent.detail.price));
        setNotice(`Price ${customEvent.detail.price} loaded from the live order book.`);
      }
    };
    window.addEventListener("market-feed:select-price", selectPrice);
    return () => window.removeEventListener("market-feed:select-price", selectPrice);
  }, [setValue]);
  const placeOrder = async (values: OrderValues) => {
    setNotice("Submitting order…");
    setNoticeType("info");
    try {
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:3001"}/api/orders`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            userId: 1,          // seeded demo user (Raman)
            stockId: 1,         // BTC
            side,
            type: orderType,
            price: values.price,
            qty: values.amount,
          }),
        }
      );
      const payload = await res.json();
      if (!res.ok) {
        setNoticeType("error");
        setNotice(`Order rejected: ${payload.error ?? res.statusText}`);
        return;
      }
      setOpenOrders((orders) => [...orders, { ...values, id: Date.now(), side }]);
      setNoticeType("info");
      setNotice(`✓ Order #${payload.orderId ?? "?"} submitted — pending match in engine.`);
    } catch (err) {
      setNoticeType("error");
      setNotice("Network error — is the backend running on port 3000?");
    }
  };
  const fillFromBook = (bookPrice: string) => {
    if (bookPrice !== "—") {
      const numericPrice = Number(bookPrice.replace(/,/g, ""));
      if (!Number.isFinite(numericPrice)) {
        setNotice("That order-book price is unavailable for trading.");
        return;
      }
      setValue("price", numericPrice);
      setNotice(`Price ${bookPrice} loaded from the order book.`);
    }
  };
  const renderPage = () => {
    if (activePage === "Markets") return <MarketsPage onTrade={() => setActivePage("Trade")} />;
    if (activePage === "Futures") return <FuturesPage />;
    if (activePage === "P2P") return <P2PPage />;
    if (activePage === "Earn") return <EarnPage />;
    if (activePage === "Wallet") return <WalletPage />;
    if (activePage === "Auth") return <AuthPage />;
    return null;
  };

  return (
    <main className="app-shell">
      <header className="topbar"><button className="brand-lockup brand-button" onClick={() => setActivePage("Markets")}><div className="brand-mark">V</div><span>{BRAND.name}</span></button><nav className="primary-nav" aria-label="Primary navigation">{navItems.map((item) => <button className={item === activePage ? "selected" : ""} onClick={() => setActivePage(item)} key={item}>{item}</button>)}</nav><div className="top-actions"><button className="icon-button" aria-label="Search"><Search size={16} /></button><button className="icon-button" aria-label="Notifications"><Bell size={16} /></button><button className="outline-button" onClick={() => setActivePage("Wallet")}><Wallet size={15} /> Connect wallet</button><button className="avatar" aria-label="Account menu" onClick={() => setActivePage("Auth")}>A</button></div></header>
      <div className="demo-banner"><span className="status-dot" /> Demo terminal — market data and order actions are mocked until the frontend data layer is connected.</div>
      <section className="ticker-strip" aria-label="Market ticker">{watchlist.map(([pair, tickerPrice, change, direction]) => <div className="ticker-item" key={pair}><Star size={13} /><span>{pair}</span><strong>{tickerPrice}</strong><em className={direction}>{change}</em></div>)}<button className="ticker-add" aria-label="Add market"><Plus size={14} /></button></section>
      {activePage !== "Trade" ? <>{renderPage()}<footer className="statusbar"><span><i className="status-dot" /> Systems operational</span><span>WebSocket <b className="positive">Connected</b></span><span>Demo data layer</span><span className="footer-spacer" /><span>Docs</span><span>Support</span><span>v0.3 demo</span></footer></> : <>
      <div className="terminal-grid">
        <section className="panel chart-panel"><div className="panel-header pair-header"><div className="pair-name"><span className="coin-icon">₿</span><div><h1>BTC / USDT <ChevronDown size={15} /></h1><p>Bitcoin <span className="muted">·</span> Spot</p></div></div><div className="pair-stats"><div><span>Last price</span><strong className="positive">68,420.10</strong></div><div><span>24h change</span><strong className="positive">+2.84%</strong></div><div><span>24h high</span><strong>69,104.20</strong></div><div><span>24h volume</span><strong>1.82B USDT</strong></div></div><button className="icon-button" aria-label="Chart settings"><Settings size={16} /></button></div><div className="toolbar"><div className="tool-group"><button className={chartView === "Candles" ? "tool-active" : ""} onClick={() => setChartView("Candles")}>Candles</button><button className={chartView === "Depth" ? "tool-active" : ""} onClick={() => setChartView("Depth")}>Depth</button><span className="divider" /><button className={showIndicators ? "tool-active" : ""} onClick={() => setShowIndicators((visible) => !visible)}>Indicators</button><button className={showCompare ? "tool-active" : ""} onClick={() => setShowCompare((visible) => !visible)}>Compare</button></div><div className="tool-group"><button aria-label="Chart settings"><SlidersHorizontal size={15} /></button><button>Fullscreen</button></div></div><div className="chart-area"><Chart /><div className="chart-mode-note">{chartView === "Depth" ? "Depth view selected · live book is shown below" : "Candlestick view"}{showIndicators ? " · EMA overlay enabled" : ""}{showCompare ? " · ETH comparison enabled" : ""}</div><div className="chart-timeframe"><span>1m</span><span>5m</span><span className="active">1h</span><span>4h</span><span>1D</span></div></div></section>
        <aside className="panel book-panel"><div className="panel-header"><div><h2>Order book</h2><p className="muted">BTC / USDT</p></div><button className="icon-button"><SlidersHorizontal size={15} /></button></div><div className="book-tabs"><button className={orderBookView === "Depth" ? "active" : ""} onClick={() => setOrderBookView("Depth")}>Depth</button><button className={orderBookView === "Trades" ? "active" : ""} onClick={() => setOrderBookView("Trades")}>Trades</button></div>{orderBookView === "Depth" ? <><div className="book-head"><span>Price (USDT)</span><span>Size (BTC)</span><span>Total</span></div><div className="book-rows">{orderBook.map(([bookPrice, size, type]) => <button className={`book-row ${type}`} key={bookPrice} onClick={() => fillFromBook(bookPrice)} aria-label={`Trade at ${bookPrice}`}><span>{bookPrice}</span><span>{size}</span><span>{size === "—" ? "—" : "Trade"}</span></button>)}</div><div className="spread"><span>Spread</span><strong>6.20</strong><span>0.009%</span></div></> : null}<div className="recent-header"><h3>{orderBookView === "Trades" ? "Recent trades" : "Recent trades"}</h3><span>Price</span><span>Amount</span></div><div className="recent-trades"><div><span className="negative">68,418.20</span><span>0.014</span><time>12:42:08</time></div><div><span className="positive">68,421.70</span><span>0.032</span><time>12:42:04</time></div><div><span className="positive">68,420.10</span><span>0.008</span><time>12:42:01</time></div></div></aside>
        <section className="panel order-panel"><div className="panel-header"><div><h2>Place order</h2><p className="muted">Available · {side === "BUY" ? "12,480.00 USDT" : "0.84 BTC"}</p></div><button className="icon-button"><CircleHelp size={15} /></button></div><div className="order-tabs"><button type="button" className={side === "BUY" ? "active buy" : ""} onClick={() => setSide("BUY")}>Buy</button><button type="button" className={side === "SELL" ? "active sell" : ""} onClick={() => setSide("SELL")}>Sell</button></div><div className="form-tabs"><button type="button" className={orderType === "LIMIT" ? "active" : ""} onClick={() => setOrderType("LIMIT")}>Limit</button><button type="button" className={orderType === "MARKET" ? "active" : ""} onClick={() => setOrderType("MARKET")}>Market</button><button type="button">Stop limit</button></div><form onSubmit={handleSubmit(placeOrder)}><label>Price <span>USDT</span><input {...register("price", { valueAsNumber: true })} disabled={orderType === "MARKET"} aria-invalid={Boolean(errors.price)} />{errors.price && <small className="field-error">{errors.price.message}</small>}</label><label>Amount <span>BTC</span><input {...register("amount", { valueAsNumber: true })} placeholder="0.00" aria-invalid={Boolean(errors.amount)} />{errors.amount && <small className="field-error">{errors.amount.message}</small>}</label><div className="range-row"><span>Available</span><strong>{side === "BUY" ? "12,480.00 USDT" : "0.84 BTC"}</strong></div><input className="range" type="range" min="0" max="100" value={percentage} onChange={(event) => { const next = Number(event.target.value); setPercentage(next); if (orderType === "LIMIT") setValue("amount", Number(((12480 * next / 100) / Math.max(price, 1)).toFixed(6))); }} /><div className="range-labels"><span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></div><div className="order-summary"><span>Est. total</span><strong>{estimatedTotal ? `${estimatedTotal.toLocaleString("en-US", { maximumFractionDigits: 2 })} USDT` : "— USDT"}</strong></div><button className={`cta ${side === "SELL" ? "sell-cta" : ""}`} type="submit">{side === "BUY" ? "Place buy order" : "Place sell order"}</button></form>{notice && <p className="order-notice" role="status">{notice}</p>}<p className="secure-note"><Command size={13} /> Placement only — settlement waits for TRADE_EXECUTED.</p></section>
        <section className="panel history-panel"><div className="history-tabs"><button className="active">Open orders <span>{openOrders.length}</span></button><button>Order history</button><button>Trade history</button><button>Assets</button></div>{openOrders.length === 0 ? <div className="empty-state"><div className="empty-icon"><Menu size={18} /></div><strong>No open orders</strong><p>Limit orders you place will appear here.</p></div> : <div className="open-order-list">{openOrders.map((order) => <div className="open-order" key={order.id}><span className={order.side === "BUY" ? "positive" : "negative"}>{order.side}</span><span>{order.amount} BTC @ {order.price.toLocaleString()}</span><button onClick={() => setOpenOrders((orders) => orders.filter((item) => item.id !== order.id))}>Cancel</button></div>)}</div>}</section>
      </div>
      <footer className="statusbar"><span><i className="status-dot" /> Systems operational</span><span>WebSocket <b className="positive">Connected</b></span><span>Latency 42ms</span><span className="footer-spacer" /><span>Docs</span><span>Support</span><span>v0.2 demo</span></footer>
      </>}
    </main>
  );
}
