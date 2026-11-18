export type MarketPair = {
  id: string;
  label: string;
  binanceSymbol: string;
  quote: string;
  derivedPrice?: {
    enabled: boolean;
    label: "Derived price";
    usdtInrEnv: string;
  };
};

export const MARKET_PAIRS: Record<string, MarketPair> = {
  BTCUSDT: {
    id: "BTCUSDT",
    label: "BTC / USDT",
    binanceSymbol: "BTCUSDT",
    quote: "USDT",
  },
  BTCINR: {
    id: "BTCINR",
    label: "BTC / INR",
    binanceSymbol: "BTCUSDT",
    quote: "INR",
    derivedPrice: {
      enabled: false,
      label: "Derived price",
      usdtInrEnv: "NEXT_PUBLIC_USDT_INR_RATE",
    },
  },
};

export function getMarketPair(pair: string): MarketPair | undefined {
  return MARKET_PAIRS[pair.toUpperCase()];
}
