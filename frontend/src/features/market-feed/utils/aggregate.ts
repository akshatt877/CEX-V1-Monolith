import type { DepthLevel } from "../core/types";

export function aggregateLevels(levels: DepthLevel[], tickSize: number, side: "bid" | "ask"): DepthLevel[] {
  const grouped = new Map<string, number>();
  for (const level of levels) {
    const price = Number(level.price);
    const bucket = side === "bid" ? Math.floor(price / tickSize) * tickSize : Math.ceil(price / tickSize) * tickSize;
    const key = bucket.toString();
    grouped.set(key, (grouped.get(key) ?? 0) + Number(level.quantity));
  }
  return [...grouped.entries()].map(([price, quantity]) => ({ price, quantity: quantity.toString() }))
    .sort((a, b) => side === "bid" ? Number(b.price) - Number(a.price) : Number(a.price) - Number(b.price));
}
