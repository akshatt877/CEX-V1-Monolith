# Vaultline CEX

Vaultline is a work-in-progress central exchange monolith with a Next.js trading terminal and an Express, PostgreSQL, Redis, and WebSocket backend.

## Architecture

```text
Next.js Frontend
      |
      | REST / WebSocket
      v
Express API Gateway ---- Redis Streams ---- Matching Worker
      |                        |
      |                        v
      |                   Trade Worker
      |                        |
      +------ PostgreSQL <------+
```

- The frontend provides the terminal interface and live market-feed components.
- Express exposes balance, order, public market, and help APIs.
- PostgreSQL stores users, assets, balances, resting orders, fills, and trade history.
- Redis carries order and trade work through streams and broadcasts executed trades.
- An in-memory orderbook engine performs limit and market matching.
- A WebSocket server forwards live trade updates to connected frontend clients.

## Implemented

### Trading engine

- Limit and market buy/sell order types.
- In-memory bid and ask queues with price-based priority.
- Limit order matching when the best bid meets or exceeds the best ask.
- Market orders consume opposite-side liquidity until quantity is filled or the book is empty.
- Partial fill calculations and remaining quantity handling.
- Order cancellation through the engine.
- Orderbook hydration from open PostgreSQL orders on worker startup.
- Redis stream workers for order matching and database settlement.

### Ledger and database

- PostgreSQL connection pooling with SSL configuration.
- Schema for users, stocks, balances, orders, fills, and trade records.
- Balance locking for limit orders.
- Database migration and seed scripts.
- Balance, order, fill, and trade settlement updates.
- Database constraints for positive quantities and locked-balance limits.
- Seller and buyer balance settlement after matched trades.

### APIs and real-time feeds

- `GET /health` for server health.
- `GET /api/balances/:userId` for user balances.
- `POST /api/orders` for order placement.
- `GET /api/public/orderbook/:symbol` for public orderbook depth.
- `GET /api/public/trades/:symbol` for recent trade history.
- `GET /api/help/:slug` for P2P, futures, and Earn help articles.
- `GET /debug/engine` for development-time engine inspection.
- WebSocket live trade broadcasting through Redis.

### Frontend terminal

- Next.js 15 trading-terminal layout.
- BTC/USDT market feed panel.
- Live ticker, orderbook, spread, and recent-trade components.
- Market-feed hooks for ticker, orderbook, recent trades, and connection status.
- Aggregation and price-level orderbook buffering.
- WebSocket and REST market data integration.
- Responsive terminal components and precision controls.

## In progress

- End-to-end worker-based trade persistence and settlement.
- Public orderbook API correctness across symbols.
- Redis stream processing reliability and restart recovery.
- Cancel-order API and database synchronization.
- Reconciliation of in-memory state with PostgreSQL state.
- Authentication and account isolation.

## Planned

- JWT or session-based authentication.
- Cancel and amend order APIs.
- Open-orders and complete trade-history endpoints.
- Dedicated WebSocket subscriptions by trading pair.
- Real futures, P2P escrow, and Earn services.
- Idempotency keys and stronger API validation.
- Automated unit and integration test suites.
- Docker Compose setup for PostgreSQL and Redis.
- Production deployment configuration.

## Local setup

### Backend

```bash
cd backend
npm install
npm run dev:all
```

The backend scripts start the API gateway, matching worker, and database worker together. PostgreSQL and Redis must be reachable through environment variables.

### Frontend

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000` for the Next.js app unless the port is overridden.
The backend defaults to port `3001` so it does not conflict with Next.js.

## Environment variables

Copy `.env.example` to `.env` for the backend and `frontend/.env.example` to
`frontend/.env.local` for the frontend. Keep credentials in local environment
files and do not commit them. The backend listens on port `3001` by default;
the frontend's `NEXT_PUBLIC_API_BASE_URL` should point to that port.

Backend variables used by the current implementation:

- `DATABASE_URL`
- `REDIS_URL`
- `PORT`

Frontend variables should be declared through Next.js environment conventions and kept out of Git unless they are explicitly safe public examples.

## Data scripts

From the backend directory:

```bash
npx tsx src/db/migrate.ts
npx tsx src/db/seed.ts
```

The migration script applies [backend/src/db/init.sql](backend/src/db/init.sql). The seed script resets and creates the development dataset.

## API examples

Place a limit order:

```http
POST /api/orders
Content-Type: application/json

{
  "userId": 1,
  "symbol": "BTC",
  "price": 65000,
  "qty": 0.01,
  "side": "BUY",
  "type": "LIMIT"
}
```

Fetch public order depth:

```http
GET /api/public/orderbook/BTC
```

Fetch recent trades:

```http
GET /api/public/trades/BTC
```

## Repository status

This repository is a technical prototype and is not production-ready. P2P, futures, and Earn pages or articles describe target workflows and should not be treated as operational financial services without their backend integrations.
