import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  publish: vi.fn(),
}));

vi.mock('../config/db.js', () => ({
  dbPool: { connect: mocks.connect },
}));

vi.mock('../config/redis.js', () => ({
  redisClient: {
    publish: mocks.publish,
  },
}));

import {
  finalizeMarketOrder,
  persistCancellation,
  persistTradeToDB,
} from './db-worker.js';

describe('database worker settlement', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not settle balances or create fills for a duplicate trade event', async () => {
    const query = vi.fn(async (sql: string, _params?: unknown[]) => {
      if (sql === 'BEGIN' || sql === 'COMMIT') {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('SELECT symbol, base_asset_id, quote_asset_id')) {
        return {
          rows: [
            {
              symbol: 'ETH/USDT',
              base_asset_id: 4,
              quote_asset_id: 11,
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes("side = 'BUY'")) {
        return { rows: [{ price: '100' }], rowCount: 1 };
      }
      if (sql.includes("side = 'SELL'")) {
        return { rows: [{ id: 21 }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO trades')) {
        return { rows: [], rowCount: 0 };
      }
      throw new Error(`Unexpected SQL in duplicate-trade test: ${sql}`);
    });
    mocks.connect.mockResolvedValue({ query, release: vi.fn() });

    await persistTradeToDB({
      buyerId: '17',
      sellerId: '18',
      marketId: '2',
      price: '100',
      qty: '0.1',
      buyerOrderId: '20',
      sellerOrderId: '21',
    });

    expect(query).toHaveBeenCalledWith('COMMIT');
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO fills'))).toBe(
      false,
    );
    expect(
      query.mock.calls.some(([sql]) => sql.includes('UPDATE balances')),
    ).toBe(false);
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it('unlocks only the remaining quote reservation when cancelling a buy', async () => {
    const query = vi.fn(async (sql: string, _params?: unknown[]) => {
      if (sql === 'BEGIN' || sql === 'COMMIT') {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM orders')) {
        return {
          rows: [
            {
              id: 30,
              side: 'BUY',
              status: 'PARTIALLY_FILLED',
              market_id: 2,
              price: '100',
              qty: '2',
              filled_qty: '0.5',
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM markets')) {
        return {
          rows: [{ base_asset_id: 4, quote_asset_id: 11 }],
          rowCount: 1,
        };
      }
      if (sql.includes('UPDATE balances')) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('UPDATE orders')) {
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected SQL in cancellation test: ${sql}`);
    });
    mocks.connect.mockResolvedValue({ query, release: vi.fn() });
    mocks.publish.mockResolvedValue(1);

    await persistCancellation({
      orderId: '30',
      userId: '17',
      marketId: '2',
    });

    const unlock = query.mock.calls.find(([sql]) =>
      sql.includes('UPDATE balances'),
    );
    expect(unlock?.[1]).toEqual(['150', '17', 11]);
    expect(query).toHaveBeenCalledWith('COMMIT');
    expect(mocks.publish).toHaveBeenCalledOnce();
  });

  it('settles a market buy and releases its unspent quote budget', async () => {
    const query = vi.fn(async (sql: string, _params?: unknown[]) => {
      if (sql === 'BEGIN' || sql === 'COMMIT') {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM orders')) {
        return {
          rows: [
            {
              id: 45,
              user_id: 17,
              market_id: 2,
              side: 'BUY',
              type: 'MARKET',
              qty: '0',
              quote_amount: '25',
              filled_qty: '0.2',
              status: 'PARTIALLY_FILLED',
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM markets')) {
        return {
          rows: [{ base_asset_id: 4, quote_asset_id: 11 }],
          rowCount: 1,
        };
      }
      if (sql.includes('SUM(price * quantity)')) {
        return { rows: [{ spent: '20' }], rowCount: 1 };
      }
      if (sql.includes('UPDATE balances')) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('UPDATE orders')) {
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected SQL in market-finalization test: ${sql}`);
    });
    mocks.connect.mockResolvedValue({ query, release: vi.fn() });
    mocks.publish.mockResolvedValue(1);

    await finalizeMarketOrder({
      orderId: '45',
      userId: '17',
      marketId: '2',
    });

    const unlock = query.mock.calls.find(([sql]) =>
      sql.includes('UPDATE balances'),
    );
    expect(unlock?.[1]).toEqual(['5', '17', 11]);
    const finalOrderUpdate = query.mock.calls.find(([sql]) =>
      sql.includes('UPDATE orders'),
    );
    expect(finalOrderUpdate?.[1]).toEqual(['CANCELLED', '45', '17', '2']);
    expect(query).toHaveBeenCalledWith('COMMIT');
    expect(mocks.publish).toHaveBeenCalledOnce();
  });

  it('does not release funds again when a market result is replayed', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql === 'BEGIN' || sql === 'COMMIT') {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM orders')) {
        return {
          rows: [
            {
              type: 'MARKET',
              status: 'CANCELLED',
            },
          ],
          rowCount: 1,
        };
      }
      throw new Error(`Unexpected SQL in replay test: ${sql}`);
    });
    mocks.connect.mockResolvedValue({ query, release: vi.fn() });

    await finalizeMarketOrder({
      orderId: '45',
      userId: '17',
      marketId: '2',
    });

    expect(query.mock.calls.some(([sql]) => sql.includes('UPDATE balances'))).toBe(
      false,
    );
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledWith('COMMIT');
  });
});
