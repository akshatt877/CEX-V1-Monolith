import { useMarketFeed } from "../store/useMarketStore";

export function useRecentTrades() {
  return useMarketFeed((state) => state.trades);
}
