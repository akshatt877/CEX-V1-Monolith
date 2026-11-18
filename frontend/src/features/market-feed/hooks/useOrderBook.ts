import { useMarketFeed } from "../store/useMarketStore";

export function useOrderBook() {
  return useMarketFeed((state) => ({ bids: state.bids, asks: state.asks }));
}
