import { create } from "zustand";
import type { ConnectionState, DepthLevel, Ticker, Trade } from "../core/types";

export type MarketFeedState = {
  pair: string;
  connection: ConnectionState;
  bids: DepthLevel[];
  asks: DepthLevel[];
  trades: Trade[];
  ticker: Ticker | null;
};

const initialState: MarketFeedState = {
  pair: "",
  connection: "offline",
  bids: [],
  asks: [],
  trades: [],
  ticker: null,
};

export const useMarketFeed = create<MarketFeedState & {
  setFeed: (patch: Partial<MarketFeedState>) => void;
}>((set) => ({ ...initialState, setFeed: (patch) => set(patch) }));
