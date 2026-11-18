import type { DepthDiff, DepthLevel, DepthSnapshot } from "./types";

export type EngineResult = "applied" | "stale" | "resync";

export class OrderBookEngine {
  private readonly bids = new Map<string, string>();
  private readonly asks = new Map<string, string>();
  private lastUpdateId: number | null = null;
  private initialized = false;

  public applySnapshot(snapshot: DepthSnapshot): void {
    this.bids.clear(); this.asks.clear();
    this.setLevels(this.bids, snapshot.bids); this.setLevels(this.asks, snapshot.asks);
    this.lastUpdateId = snapshot.lastUpdateId; this.initialized = false;
  }

  public applyDiff(diff: DepthDiff): EngineResult {
    if (this.lastUpdateId === null) return "resync";
    if (diff.finalUpdateId <= this.lastUpdateId) return "stale";
    if (!this.initialized) {
      if (!(diff.firstUpdateId <= this.lastUpdateId + 1 && this.lastUpdateId + 1 <= diff.finalUpdateId)) return "resync";
      this.initialized = true;
    } else if (!(diff.firstUpdateId <= this.lastUpdateId + 1 && this.lastUpdateId + 1 <= diff.finalUpdateId)) {
      return "resync";
    }
    this.setLevels(this.bids, diff.bids); this.setLevels(this.asks, diff.asks);
    this.lastUpdateId = diff.finalUpdateId;
    return this.bestBid() >= this.bestAsk() ? "resync" : "applied";
  }

  public reset(): void { this.bids.clear(); this.asks.clear(); this.lastUpdateId = null; this.initialized = false; }
  public getLevels(side: "bid" | "ask"): DepthLevel[] {
    const source = side === "bid" ? this.bids : this.asks;
    return [...source.entries()].map(([price, quantity]) => ({ price, quantity }))
      .sort((a, b) => side === "bid" ? Number(b.price) - Number(a.price) : Number(a.price) - Number(b.price));
  }
  private setLevels(target: Map<string, string>, levels: DepthLevel[]): void {
    for (const [price, quantity] of levels.map(({ price, quantity }) => [price, quantity] as const)) {
      if (quantity === "0") target.delete(price); else target.set(price, quantity);
    }
  }
  private bestBid(): number { return Number(this.getLevels("bid")[0]?.price ?? 0); }
  private bestAsk(): number { return Number(this.getLevels("ask")[0]?.price ?? Number.MAX_SAFE_INTEGER); }
}
