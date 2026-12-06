# Market Feed

This feature is isolated under `src/features/market-feed/`. It is a read-only,
public Binance reference-data feed with no API key, authentication, user data,
order placement, or account balance access.

## Delivery status

Phase 1 is scaffold-only. The public types, configuration boundaries, store
boundary, and component entry point are in place. Subsequent phases will add
the pure order-book engine, socket lifecycle, batching, UI, fallbacks, and
tests in the order requested.

## Architecture

- `config/`: configurable Binance REST/WebSocket hosts and pair mappings.
- `core/`: transport-independent types and market-feed primitives.
- `store/`: per-pair Zustand state boundary.
- `hooks/`: UI-facing selectors.
- `components/`: the public panel and presentation components.
- `utils/`: formatting and aggregation helpers.
- `__tests__/`: unit and replay coverage for this feature.

The panel's **Pause live feed** control closes the public WebSocket, prevents
the REST depth snapshot from being fetched, and clears displayed reference
data. **Resume live feed** starts a fresh connection and snapshot sync.

## Compliance

The UI must always label this data as:
**External Reference: Binance**.

Binance prices and depth are public reference data and are not liquidity on
VAULTLINE. Before connecting real users, replace this feed with the exchange's
own backend order book while keeping the reference-data label until that
replacement is complete.

## How to remove this feature

1. Remove the conditional `MarketFeedPanel` import/render from `components/TerminalShell.tsx`.
2. Delete this `src/features/market-feed/` folder.
3. Remove the market-feed variables from `.env.example`.

The rest of the application must compile without this folder.
