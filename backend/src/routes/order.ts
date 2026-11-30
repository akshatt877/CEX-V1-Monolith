import { Router, type Request, type Response } from 'express';
import Big from 'big.js';
import { z } from 'zod';
import { dbPool } from '../config/db.js';
import { redisClient } from '../config/redis.js';
import {
  getAuthenticatedUserId,
  requireAuth,
} from '../middleware/auth.js';

const router = Router();
router.use(requireAuth);

class OrderRequestError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
  }
}

const positiveDecimal = z
  .string()
  .max(64)
  .refine(
    (value) =>
      /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) &&
      new Big(value).gt('0'),
    'Enter a positive plain decimal value',
  );

const limitOrderSchema = z.object({
  marketId: z.coerce.number().int().positive(),
  price: positiveDecimal,
  qty: positiveDecimal,
  side: z.enum(['BUY', 'SELL']),
  type: z.literal('LIMIT'),
});

const marketOrderSchema = z.discriminatedUnion('side', [
  z.object({
    marketId: z.coerce.number().int().positive(),
    side: z.literal('BUY'),
    type: z.literal('MARKET'),
    quoteAmount: positiveDecimal,
  }),
  z.object({
    marketId: z.coerce.number().int().positive(),
    side: z.literal('SELL'),
    type: z.literal('MARKET'),
    qty: positiveDecimal,
  }),
]);

const orderSchema = z.union([limitOrderSchema, marketOrderSchema]);

function decimalPlaces(value: string): number {
  return value.split('.')[1]?.length ?? 0;
}

router.post('/', async (req: Request, res: Response): Promise<void> => {
  const parsed = orderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid order',
      issues: parsed.error.issues.map(({ path, message }) => ({
        path: path.join('.'),
        message,
      })),
    });
    return;
  }

  const userId = getAuthenticatedUserId(res);
  const { marketId, side, type } = parsed.data;
  let price = '0';
  let qty = '0';
  let quoteAmount: string | null = null;
  if (parsed.data.type === 'LIMIT') {
    price = parsed.data.price;
    qty = parsed.data.qty;
  } else if (parsed.data.side === 'BUY') {
    quoteAmount = parsed.data.quoteAmount;
  } else {
    qty = parsed.data.qty;
  }
  const client = await dbPool.connect();
  let transactionOpen = false;

  try {
    await client.query('BEGIN');
    transactionOpen = true;

    const marketResult = await client.query(
      `SELECT id, symbol, base_asset_id, quote_asset_id,
              price_precision, qty_precision
       FROM markets
       WHERE id = $1 AND status = 'ACTIVE'
       FOR SHARE`,
      [marketId],
    );
    const market = marketResult.rows[0];
    if (!market) {
      throw new OrderRequestError('Active market not found', 404);
    }
    if (
      (type === 'LIMIT' &&
        (decimalPlaces(price) > market.price_precision ||
          decimalPlaces(qty) > market.qty_precision)) ||
      (type === 'MARKET' &&
        side === 'SELL' &&
        decimalPlaces(qty) > market.qty_precision) ||
      (quoteAmount !== null && decimalPlaces(quoteAmount) > 8)
    ) {
      throw new OrderRequestError(
        'Price, quantity, or quote amount exceeds the supported precision',
        400,
      );
    }

    const baseAssetId = Number(market.base_asset_id);
    const quoteAssetId = Number(market.quote_asset_id);
    const assetIdToLock = side === 'BUY' ? quoteAssetId : baseAssetId;
    const amountToLock =
      side === 'BUY'
        ? type === 'MARKET'
          ? new Big(String(quoteAmount))
          : new Big(price).times(qty)
        : new Big(qty);

    const balanceResult = await client.query(
      `SELECT total_amount, locked_amount
       FROM balances
       WHERE user_id = $1 AND asset_id = $2
       FOR UPDATE`,
      [userId, assetIdToLock],
    );
    const balance = balanceResult.rows[0];
    if (!balance) {
      throw new OrderRequestError('Balance record not found for this asset', 400);
    }

    const available = new Big(String(balance.total_amount)).minus(
      String(balance.locked_amount),
    );
    if (available.lt(amountToLock)) {
      throw new OrderRequestError('Insufficient available balance', 400);
    }

    await client.query(
      `UPDATE balances
       SET locked_amount = locked_amount + $1::numeric
       WHERE user_id = $2 AND asset_id = $3`,
      [amountToLock.toString(), userId, assetIdToLock],
    );

    const orderResult = await client.query(
      `INSERT INTO orders
         (user_id, stock_id, market_id, side, type, price, qty,
          quote_amount, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING')
       RETURNING id`,
      [
        userId,
        baseAssetId,
        marketId,
        side,
        type,
        price,
        qty,
        quoteAmount,
      ],
    );
    const orderId = String(orderResult.rows[0].id);
    const orderPayload = {
      id: orderId,
      userId,
      stockId: String(baseAssetId),
      marketId: String(marketId),
      marketSymbol: market.symbol,
      price,
      qty,
      quoteAmount,
      qtyPrecision: market.qty_precision,
      filled: '0',
      side,
      type,
    };

    await client.query('COMMIT');
    transactionOpen = false;

    try {
      await redisClient.xadd(
        'orders:queue',
        '*',
        'orderData',
        JSON.stringify(orderPayload),
      );
    } catch (queueError) {
      console.error('Order queue enqueue failed; compensating database write:', queueError);
      try {
        await client.query('BEGIN');
        transactionOpen = true;
        const orderLockResult = await client.query(
          `SELECT id, side, market_id, stock_id, price, qty,
                  type, quote_amount
           FROM orders
           WHERE id = $1 AND user_id = $2 AND status = 'PENDING'
           FOR UPDATE`,
          [orderId, userId],
        );
        const savedOrder = orderLockResult.rows[0];
        if (!savedOrder) {
          throw new Error('Pending order could not be found for compensation');
        }

        const unlockAmount =
          savedOrder.type === 'MARKET' && side === 'BUY'
            ? new Big(String(savedOrder.quote_amount))
            : side === 'BUY'
              ? new Big(String(savedOrder.price)).times(String(savedOrder.qty))
              : new Big(String(savedOrder.qty));
        const unlockAsset =
          side === 'BUY' ? quoteAssetId : baseAssetId;
        const unlockResult = await client.query(
          `UPDATE balances
           SET locked_amount = locked_amount - $1::numeric
           WHERE user_id = $2 AND asset_id = $3
             AND locked_amount >= $1::numeric`,
          [unlockAmount.toString(), userId, unlockAsset],
        );
        if (unlockResult.rowCount !== 1) {
          throw new Error('Reserved funds could not be released');
        }
        await client.query(
          `UPDATE orders
           SET status = 'CANCELLED'
           WHERE id = $1 AND user_id = $2`,
          [orderId, userId],
        );
        await client.query('COMMIT');
        transactionOpen = false;
      } catch (compensationError) {
        if (transactionOpen) {
          await client.query('ROLLBACK');
          transactionOpen = false;
        }
        console.error('Order enqueue compensation failed:', compensationError);
        res.status(500).json({
          error: 'Order queue failed and reserved funds need reconciliation',
        });
        return;
      }

      res.status(503).json({ error: 'Order could not be queued; funds were released' });
      return;
    }

    res.status(201).json({
      success: true,
      message: `${type === 'MARKET' ? 'Market' : 'Limit'} order accepted and queued`,
      orderId,
      marketId,
      symbol: market.symbol,
    });
  } catch (error) {
    if (transactionOpen) {
      await client.query('ROLLBACK');
      transactionOpen = false;
    }
    if (error instanceof OrderRequestError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    console.error('Order placement failed:', error);
    res.status(500).json({ error: 'Unable to place order' });
  } finally {
    client.release();
  }
});

router.get('/open', async (_req: Request, res: Response): Promise<void> => {
  try {
    const userId = getAuthenticatedUserId(res);
    const result = await dbPool.query(
      `SELECT o.*, m.symbol AS market_symbol
       FROM orders o
       JOIN markets m ON m.id = o.market_id
       WHERE o.user_id = $1
         AND o.type = 'LIMIT'
         AND o.status IN ('PENDING', 'PARTIALLY_FILLED')
       ORDER BY o.created_at DESC`,
      [userId],
    );
    res.status(200).json({ success: true, orders: result.rows });
  } catch (error) {
    console.error('Error fetching open orders:', error);
    res.status(500).json({ error: 'Unable to fetch open orders' });
  }
});

router.get('/history', async (_req: Request, res: Response): Promise<void> => {
  try {
    const userId = getAuthenticatedUserId(res);
    const result = await dbPool.query(
      `SELECT o.id, o.market_id, m.symbol AS market_symbol,
              o.side, o.type, o.price, o.qty,
              LEAST(o.qty, GREATEST(o.filled_qty, execution.filled_qty)) AS filled_qty,
              CASE
                WHEN o.status IN ('PENDING', 'PARTIALLY_FILLED')
                  AND execution.filled_qty > 0
                THEN CASE
                  WHEN execution.filled_qty >= o.qty THEN 'FILLED'
                  ELSE 'PARTIALLY_FILLED'
                END
                ELSE o.status
              END AS status,
              o.created_at
       FROM orders o
       JOIN markets m ON m.id = o.market_id
       LEFT JOIN LATERAL (
         SELECT COALESCE(SUM(t.quantity), 0::numeric) AS filled_qty
         FROM trades t
         WHERE t.buyer_order_id = o.id OR t.seller_order_id = o.id
       ) execution ON TRUE
       WHERE o.user_id = $1
         AND (
           o.status IN ('FILLED', 'CANCELLED', 'PARTIALLY_FILLED')
           OR execution.filled_qty > 0
         )
       ORDER BY o.created_at DESC
       LIMIT 100`,
      [userId],
    );
    res.status(200).json({ success: true, orders: result.rows });
  } catch (error) {
    console.error('Error fetching order history:', error);
    res.status(500).json({ error: 'Unable to fetch order history' });
  }
});

router.delete('/:id', async (req: Request, res: Response): Promise<void> => {
  const userId = getAuthenticatedUserId(res);
  const orderId = req.params.id;
  if (typeof orderId !== 'string' || !/^\d+$/.test(orderId)) {
    res.status(400).json({ error: 'Invalid order ID' });
    return;
  }

  try {
    const orderResult = await dbPool.query(
      `SELECT id, market_id, side, type, status
       FROM orders
       WHERE id = $1 AND user_id = $2`,
      [orderId, userId],
    );
    const order = orderResult.rows[0];
    if (!order) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }
    if (order.type === 'MARKET') {
      res.status(409).json({ error: 'Market orders cannot be cancelled after submission' });
      return;
    }
    if (!['PENDING', 'PARTIALLY_FILLED'].includes(order.status)) {
      res.status(409).json({ error: 'Order is no longer open' });
      return;
    }

    await redisClient.xadd(
      'orders:queue',
      '*',
      'cancelData',
      JSON.stringify({
        orderId: String(order.id),
        userId,
        marketId: String(order.market_id),
        side: order.side,
      }),
    );
    res.status(202).json({ success: true, message: 'Cancellation queued' });
  } catch (error) {
    console.error('Failed to queue order cancellation:', error);
    res.status(503).json({ error: 'Unable to queue cancellation' });
  }
});

export default router;
