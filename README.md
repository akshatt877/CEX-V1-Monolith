# Vaultline CEX

Vaultline is a college/resume spot-exchange demo built with a Next.js terminal, an Express API, PostgreSQL, Redis Streams, a matching worker, and WebSockets.

## Current scope

- Spot **limit and market** orders, balances, markets, order history, and recent executions are loaded from the backend/database. Market buys take a quote-currency spend budget; market sells take a base-asset quantity.
- The live 1-minute Binance reference chart supports BTC, ETH, SOL, XRP, and BNB; all five corresponding USDT spot markets are seeded for demo trading, with VAULTLINE executions overlaid on external reference prices.
- The engine maintains separate books for each database market.
- The order book shows only open or partially filled VAULTLINE orders. It is empty when there is no resting liquidity; completed executions appear in recent internal trades.
- Binance is shown only as **External Reference** data, not VAULTLINE liquidity.
- Futures, P2P, and Earn remain demo UI only; they do not process orders, payments, subscriptions, or settlement.
- This is not production-ready and must not be used to hold real funds.

## Local setup

### Configure the backend

Use Node.js 22.12 or later in the 22.x release line for backend development and deployment.

Copy `backend/.env.example` (or the root `.env.example`) to the project root as `.env`. Set:

- `DATABASE_URL` to the Neon PostgreSQL connection string.
- `REDIS_URL` to a reachable Redis instance.
- `JWT_SECRET` to a random secret of at least 32 characters.
- `FRONTEND_ORIGINS` to the frontend origin, normally `http://localhost:3001`.
- `DB_SSL_REJECT_UNAUTHORIZED=true` to validate the PostgreSQL server certificate.
- `PORT` is the preferred local API/WebSocket port (default `3000`). Production requires Railway's injected `PORT` and binds to `0.0.0.0` without scanning other ports.

Keep `.env` out of Git and do not put credentials in frontend `NEXT_PUBLIC_` variables.

From `backend`:

```bash
npm install
npm run db:migrate
npm run db:seed
npm run dev:all
```

The schema script uses `CREATE TABLE IF NOT EXISTS` and does not drop existing tables. The seed command is development-only, inserts missing data without truncating, and refuses to run when `NODE_ENV=production`.

The development seed creates `BTC/USDT`, `ETH/USDT`, `SOL/USDT`, `XRP/USDT`, and `BNB/USDT`, with:

- `demo-buyer` / `VaultlineBuyer123!`
- `demo-seller` / `VaultlineSeller123!`

These are public development credentials and must never be used in production.

### Configure the frontend

Copy `frontend/.env.example` to `frontend/.env.local` if the default local address does not fit your setup. The frontend checks the configured API origin and, for local hosts, probes ports `3000-3010` for a healthy API. Its WebSocket connection follows the discovered API port. From `frontend`:

```bash
npm install
npm run dev
```

This starts the frontend at `http://localhost:3001` and the API, matching worker, and database worker together. The API prefers port `3000` and falls back through `3010`; the frontend discovers the healthy local port.

From the repository root in PowerShell, the same startup command is:

```powershell
npm start
```

This starts the frontend at `http://localhost:3001` along with the API, matching worker, and database worker.

For a first-time setup, install both packages and prepare the database before starting:

```powershell
npm --prefix .\backend install
npm --prefix .\frontend install
npm --prefix .\backend run db:migrate
npm --prefix .\backend run db:seed
npm start
```

The repository does not include Dockerfiles or a Compose file. PostgreSQL and Redis must be reachable at the `DATABASE_URL` and `REDIS_URL` in the root `.env`; Docker is not part of the current startup command.

## Cloud deployment

The frontend can be deployed to Vercel, with the API and its workers on Railway and PostgreSQL on Neon. Create a Neon project and use its pooled connection string for `DATABASE_URL`. Run the migration once against the new database; do not run the development seed in production.

### Vercel frontend

Import the repository as a Next.js project and set the project root directory to `frontend`. Configure this environment variable for Production (and Preview only if Preview deployments are allowed to call the API):

```text
NEXT_PUBLIC_API_BASE_URL=https://<railway-api-domain>
```

`NEXT_PUBLIC_WS_URL=wss://<railway-api-domain>` is optional; when omitted, the frontend derives the WebSocket URL from `NEXT_PUBLIC_API_BASE_URL`. These public values are embedded into the frontend build, so redeploy after changing them. Do not put database URLs or signing secrets in Vercel or in `NEXT_PUBLIC_` variables.

### Railway backend and Redis

Create a Railway Redis service and a backend service from this repository with root directory `backend`. Set these variables on the backend service:

```text
DATABASE_URL=<Neon pooled connection string>
REDIS_URL=${{Redis.REDIS_URL}}
JWT_SECRET=<generate a unique random secret of at least 32 characters>
FRONTEND_ORIGINS=https://<frontend-domain>
DB_SSL_REJECT_UNAUTHORIZED=true
NODE_ENV=production
```

Replace `Redis` in the variable reference if the Railway Redis service has a different name. Railway provides `PORT`; do not set a fixed port. Configure the API health check to use `/health`. Set `FRONTEND_ORIGINS` to the exact production frontend origin, without a trailing slash; comma-separate additional trusted origins.

Generate `JWT_SECRET` locally and paste it directly into Railway's variable editor, never into Git or chat:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

The backend currently defines development/watch commands (`tsx watch`) but no production build/start scripts. Do not use `npm run dev:all` as a production start command. Before deploying, add production build/start commands for the API, matching engine worker, and database worker, and ensure the schema SQL is included in the deployed build. Run the migration once before serving traffic; the current migration script uses `tsx`, a development dependency, so the migration environment must include it or use a compiled migration runner. The seed script intentionally refuses to run when `NODE_ENV=production`; create production accounts through registration.

For browser authentication, use frontend and API custom domains under the same parent domain (for example `app.example.com` and `api.example.com`). The session cookie uses `SameSite=Lax`; Vercel and Railway default domains are cross-site and may prevent the browser from sending the cookie on API requests.

See the [Vercel Next.js deployment guide](https://vercel.com/docs/frameworks/full-stack/nextjs), [Railway monorepo guide](https://docs.railway.com/deployments/monorepo), and [Neon connection pooling guide](https://neon.com/docs/connect/connection-pooling).

## Verification

From `backend`:

```bash
npm test
npx tsc --noEmit
```

The backend tests cover market isolation, partial matching, market-order matching and reservations, cancellation unlock amounts, and duplicate-trade/idempotent market settlement. They do not connect to Neon or Redis.

## API overview

- `POST /api/auth/register` and `POST /api/auth/login` create an httpOnly JWT session.
- `GET /api/public/markets` lists active database markets and their latest internal trade price.
- `GET /api/public/orderbook/:marketId` and `GET /api/public/trades/:marketId` return market-specific data.
- `GET /api/balances`, `POST /api/orders`, `GET /api/orders/open`, `GET /api/orders/history`, and `DELETE /api/orders/:id` require authentication.
- `GET /health` reports API health.

Place a limit order using decimal strings:

```http
POST /api/orders
Content-Type: application/json

{
  "marketId": 1,
  "price": "65000",
  "qty": "0.01",
  "side": "BUY",
  "type": "LIMIT"
}
```

Market buys reserve and spend up to `quoteAmount` in the quote asset:

```json
{
  "marketId": 1,
  "quoteAmount": "100",
  "side": "BUY",
  "type": "MARKET"
}
```

Market sells reserve the requested base-asset `qty`:

```json
{
  "marketId": 1,
  "qty": "0.001",
  "side": "SELL",
  "type": "MARKET"
}
```

Both market order types execute immediately against the best VAULTLINE prices available. Any unfilled remainder is canceled and its reserved funds are released; no market order is left resting in the book.

The `marketId` is obtained from `GET /api/public/markets`; the account ID is taken from the authenticated session, not the request body.

## Database scripts

From `backend`:

```bash
npm run db:migrate
npm run db:seed
```

The schema is defined in [backend/src/db/init.sql](backend/src/db/init.sql).

## Railway deployment

Create separate Railway services for the API (`CEX-API`) and matching/settlement workers (or separate `engine` and `db-worker` services), each with the service **Root Directory** set to `backend`. `backend/railway.toml` configures the Railpack build command:

```bash
npm ci --include=dev && npm run build
```

Set the start command per Railway service:
- API service: `npm run start:api`
- Combined workers service: `npm run start:workers` (or separate services using `npm run start:engine` and `npm run start:db`)

Configure `NODE_ENV=production`, `DATABASE_URL`, and `REDIS_URL` on every backend service. `DB_POOL_MAX` is optional (default `5`) and must be at least `2` because each worker holds a PostgreSQL connection for its advisory lock while running queries. The API service also needs:
- `JWT_SECRET` (minimum 32 characters)
- `FRONTEND_ORIGINS` (comma-separated Vercel/frontend origins, e.g. `https://your-app.vercel.app`)

Use Node.js 22.12 or later in the 22.x release line. Railway injects `PORT` into every service. The API and the workers bind `0.0.0.0:$PORT` and serve `GET /health`, which is the path in `backend/railway.toml`. Workers listen only when Railway environment variables are present, so local `npm run dev:*` does not take the API port. Reference `DATABASE_URL` and `REDIS_URL` on CEX-API, CEX-Engine, and CEX-DB-Worker; a service missing either variable exits on startup. Use the private `*.railway.internal` URLs (they are not TLS) or a public URL with `sslmode=require`. PostgreSQL and Redis certificate verification stays enabled for TLS connections. In `NODE_ENV=production`, auth cookies automatically use `SameSite=None; Secure` for cross-site Vercel-to-Railway sessions.

Run `npm run db:migrate:prod` once against the production Neon database before starting the services. Do not run `npm run db:seed` in production, and do not use `npm run dev:all` as a production start command.

## Vercel deployment (Frontend)

Create a Vercel project with **Root Directory** set to `frontend` and framework preset **Next.js**. Configure:
- `NEXT_PUBLIC_API_BASE_URL` = your Railway API HTTPS URL (e.g. `https://cex-api-production.up.railway.app`)
- Optional `NEXT_PUBLIC_WS_URL` = matching `wss://` URL (defaults to `NEXT_PUBLIC_API_BASE_URL` with `https` replaced by `wss`)
