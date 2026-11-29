/**
 * Binance Market Maker — Simulation Worker
 *
 * Connects to Binance's FREE public WebSocket stream (no API key needed).
 * Tracks the live BTC/USDT price and places a ladder of realistic LIMIT
 * orders on both sides of the book into our internal exchange.
 *
 * Result: Our orderbook always has depth around the real market price,
 * making the simulation feel like a live exchange.
 *
 * Stream used: wss://stream.binance.com:9443/ws/btcusdt@aggTrade
 */

import WebSocket from 'ws';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

// ── Config ──────────────────────────────────────────────────────────────────

const API_BASE        = `http://localhost:${process.env.PORT || 3001}/api`;
const BINANCE_WS      = 'wss://stream.binance.com:9443/ws/btcusdt@aggTrade';
const BTC_STOCK_ID    = 1;

// Two seeded users act as market makers on opposing sides
const BUYER_ID        = 1;   // Raman  — places BID ladder
const SELLER_ID       = 2;   // Akshat — places ASK ladder

// How many price levels to place on each side
const LADDER_DEPTH    = 3;

// Spread per level ($ distance from mid price per step)
const LEVEL_SPREAD    = 10;    // e.g. mid=95000 → bids: 94990, 94980, 94970

// Qty per order (BTC)
const ORDER_QTY       = 0.01;

// How many Binance ticks to skip before placing a new ladder
// (aggTrade fires ~1-5x per second; 30 ticks ≈ every ~10 seconds)
const TICK_THROTTLE   = 30;

// ── State ───────────────────────────────────────────────────────────────────

let livePrice: number | null = null;
let tickCount  = 0;
let isPlacing  = false;

// ── Helpers ─────────────────────────────────────────────────────────────────

async function placeOrder(
  userId: number,
  side: 'BUY' | 'SELL',
  price: number,
  qty: number,
) {
  const body = {
    userId,
    stockId: BTC_STOCK_ID,
    side,
    type: 'LIMIT',
    price: parseFloat(price.toFixed(2)),
    qty,
  };

  const res = await fetch(`${API_BASE}/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    // Insufficient funds is expected when the ladder has fully locked the balance
    if ((err as any).error?.includes('Insufficient')) return;
    console.warn(`[MM] Order rejected (${side} $${price}):`, (err as any).error ?? res.status);
  }
}

async function placeLadder(midPrice: number) {
  if (isPlacing) return;
  isPlacing = true;

  console.log(`\n[MM] ── Placing ladder around live BTC price $${midPrice.toFixed(2)} ──`);

  const bidPromises: Promise<void>[] = [];
  const askPromises: Promise<void>[] = [];

  for (let i = 1; i <= LADDER_DEPTH; i++) {
    const bidPrice = midPrice - i * LEVEL_SPREAD;
    const askPrice = midPrice + i * LEVEL_SPREAD;

    bidPromises.push(placeOrder(BUYER_ID,  'BUY',  bidPrice, ORDER_QTY));
    askPromises.push(placeOrder(SELLER_ID, 'SELL', askPrice, ORDER_QTY));
  }

  await Promise.all([...bidPromises, ...askPromises]);

  console.log(`[MM] ✓ Ladder placed — ${LADDER_DEPTH} bids + ${LADDER_DEPTH} asks`);
  isPlacing = false;
}

// ── Binance WebSocket ────────────────────────────────────────────────────────

function connect() {
  console.log('[MM] Connecting to Binance public feed (btcusdt@aggTrade)...');
  const ws = new WebSocket(BINANCE_WS);

  ws.on('open', () => {
    console.log('[MM] ✓ Connected to Binance. Waiting for first price tick...');
  });

  ws.on('message', (raw: Buffer) => {
    try {
      const data = JSON.parse(raw.toString());
      const price = parseFloat(data.p);  // aggTrade "p" field = execution price
      if (isNaN(price)) return;

      livePrice = price;
      tickCount++;

      if (tickCount % TICK_THROTTLE === 0 && livePrice) {
        placeLadder(livePrice).catch(err =>
          console.error('[MM] Ladder error:', err.message),
        );
      }
    } catch {
      // ignore malformed frames
    }
  });

  ws.on('close', () => {
    console.warn('[MM] Binance WS closed. Reconnecting in 5s...');
    setTimeout(connect, 5000);
  });

  ws.on('error', (err: Error) => {
    console.error('[MM] Binance WS error:', err.message);
    ws.terminate();
  });

  // Binance requires responding to pings (ws lib handles pong automatically,
  // but we log it so you can see the heartbeat in the console)
  ws.on('ping', () => {
    console.log('[MM] ♥ Binance ping received — pong sent');
  });
}

// ── Boot ─────────────────────────────────────────────────────────────────────

async function waitForApi(retries = 20): Promise<void> {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(`${API_BASE.replace('/api', '')}/health`);
      if (res.ok) {
        console.log('[MM] ✓ Internal API is ready.');
        return;
      }
    } catch {
      // not up yet
    }
    console.log(`[MM] Waiting for API... (${i + 1}/${retries})`);
    await new Promise(r => setTimeout(r, 2000));
  }
  throw new Error('[MM] API never became ready. Exiting.');
}

(async () => {
  console.log('═══════════════════════════════════════════════');
  console.log('  Nexis CEX — Binance Market Maker Simulation  ');
  console.log('═══════════════════════════════════════════════');
  await waitForApi();
  connect();
})();
