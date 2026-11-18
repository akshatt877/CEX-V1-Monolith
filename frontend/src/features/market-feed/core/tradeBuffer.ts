import type { Trade } from "./types";

export class TradeBuffer {
  private readonly buffer: Trade[] = [];
  public constructor(private readonly capacity = 50) {}

  public push(trade: Trade): void {
    this.buffer.unshift(trade);
    if (this.buffer.length > this.capacity) this.buffer.pop();
  }

  public values(): Trade[] {
    return [...this.buffer];
  }

  public get size(): number {
    return this.buffer.length;
  }
}
