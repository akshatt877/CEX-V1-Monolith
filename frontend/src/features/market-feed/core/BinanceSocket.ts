import { BINANCE_ENDPOINTS, DEPTH_MODE } from "../config/endpoints";
import type { ConnectionState, DepthDiff, Ticker, Trade } from "./types";

export type BinanceSocketOptions = {
  symbol: string;
  onStateChange?: (state: ConnectionState) => void;
  onDepth?: (event: DepthDiff) => void;
  onTrade?: (trade: Trade) => void;
  onTicker?: (ticker: Ticker) => void;
};

export class BinanceSocket {
  private socket: WebSocket | null = null;
  private retries = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private hostIndex = 0;
  private stopped = false;
  private depthReady = false;
  private readonly depthBuffer: DepthDiff[] = [];
  public constructor(private readonly options: BinanceSocketOptions) {}

  public connect(): void {
    this.stopped = false; this.options.onStateChange?.("connecting");
    const stream = `${this.options.symbol.toLowerCase()}@depth@100ms/${this.options.symbol.toLowerCase()}@trade/${this.options.symbol.toLowerCase()}@ticker`;
    const url = `${BINANCE_ENDPOINTS.websocket[this.hostIndex]}/stream?streams=${stream}`;
    try {
      this.socket = new WebSocket(url);
      this.socket.onopen = () => { this.retries = 0; this.options.onStateChange?.("live"); };
      this.socket.onmessage = (message) => this.handle(message.data);
      this.socket.onerror = () => this.scheduleReconnect();
      this.socket.onclose = () => { if (!this.stopped) this.scheduleReconnect(); };
    } catch { this.scheduleReconnect(); }
  }

  public close(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.socket?.close(); this.socket = null; this.options.onStateChange?.("offline");
  }
  public setDepthReady(ready = true): void {
    this.depthReady = ready;
    if (ready) for (const diff of this.depthBuffer.splice(0)) this.options.onDepth?.(diff);
  }
  private handle(raw: string): void {
    try {
      const event = JSON.parse(raw).data;
      if (event.e === "depthUpdate") {
        const diff = { firstUpdateId: event.U, finalUpdateId: event.u, bids: event.b.map(([price, quantity]: string[]) => ({ price, quantity })), asks: event.a.map(([price, quantity]: string[]) => ({ price, quantity })) };
        if (this.depthReady) this.options.onDepth?.(diff); else this.depthBuffer.push(diff);
      }
      if (event.e === "trade") this.options.onTrade?.({ tradeId: event.t, price: event.p, quantity: event.q, eventTime: event.T, buyerIsMaker: event.m });
      if (event.e === "24hrTicker") this.options.onTicker?.({ symbol: event.s, lastPrice: event.c, priceChangePercent: event.P, highPrice: event.h, lowPrice: event.l, volume: event.v, eventTime: event.E });
    } catch { /* malformed public messages are ignored */ }
  }
  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.options.onStateChange?.("reconnecting");
    this.hostIndex = (this.hostIndex + 1) % BINANCE_ENDPOINTS.websocket.length;
    const delay = Math.min(30000, 1000 * 2 ** this.retries++) + Math.floor(Math.random() * 250);
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.connect(); }, delay);
  }
}
