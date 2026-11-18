import { useMarketFeed } from "../store/useMarketStore";

export function useConnectionStatus() {
  return useMarketFeed((state) => state.connection);
}
