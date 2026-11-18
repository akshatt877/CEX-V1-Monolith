export const BINANCE_ENDPOINTS = {
  websocket: [
    process.env.NEXT_PUBLIC_BINANCE_WS_URL ?? "wss://stream.binance.com:9443",
    process.env.NEXT_PUBLIC_BINANCE_WS_FALLBACK_URL ?? "wss://data-stream.binance.vision",
  ],
  rest: [
    process.env.NEXT_PUBLIC_BINANCE_REST_URL ?? "https://api.binance.com",
    process.env.NEXT_PUBLIC_BINANCE_REST_FALLBACK_URL ?? "https://data-api.binance.vision",
  ],
} as const;

export const DEPTH_MODE: "diff" | "partial" =
  process.env.NEXT_PUBLIC_DEPTH_MODE === "partial" ? "partial" : "diff";

export const DEV_STATS = process.env.NEXT_PUBLIC_DEV_STATS === "true";
