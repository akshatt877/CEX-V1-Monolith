export type ConnectionState =
  | "connecting"
  | "syncing"
  | "live"
  | "resyncing"
  | "reconnecting"
  | "blocked"
  | "offline";

export type DepthLevel = {
  price: string;
  quantity: string;
};

export type DepthSnapshot = {
  lastUpdateId: number;
  bids: DepthLevel[];
  asks: DepthLevel[];
};

export type DepthDiff = {
  firstUpdateId: number;
  finalUpdateId: number;
  bids: DepthLevel[];
  asks: DepthLevel[];
};

export type Trade = {
  tradeId: number;
  price: string;
  quantity: string;
  eventTime: number;
  buyerIsMaker: boolean;
};

export type Ticker = {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
  highPrice: string;
  lowPrice: string;
  volume: string;
  eventTime: number;
};

export type Kline = {
  startTime: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  closed: boolean;
};
