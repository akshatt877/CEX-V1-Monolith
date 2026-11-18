import { useMarketFeed } from "../store/useMarketStore";

export function useTicker() {
  return useMarketFeed((state) => state.ticker);
}
