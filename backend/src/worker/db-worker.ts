import Big from 'big.js';
import { redisClient } from '../config/redis.js';
import { dbPool } from '../config/db.js';

type TradePayload = {
  buyerId: string;
  sellerId: string;
  marketId: string;
  price: string;
  qty: string;
  buyerOrderId: string;
  sellerOrderId: string;
};

type CancelPayload = {
  orderId: string;
  userId: string;
  marketId: string;
};

type MarketOrderResultPayload = {
  orderId: string;
  userId: string;
  marketId: string;
};

let shuttingDown = false;

async function processTradeStream() {
  console.log("DB_WORKER Listening for matched trades on 'trades:queue'...");
  let lastId = '$';

  while (!shuttingDown) {
    try {
      const stream = await redisClient.xread(
        'BLOCK',
        0,
        'STREAMS',
        'trades:queue',
        lastId,
      );
      const messages = stream?.[0]?.[1] ?? [];

      for (const message of messages) {
        const values = message[1];
        const tradeIndex = values.indexOf('tradeData');
        const cancelIndex = values.indexOf('cancelData');
        const marketOrderResultIndex = values.indexOf('marketOrderResult');

        if (tradeIndex !== -1) {
          const rawTrade = values[tradeIndex + 1];
          if (typeof rawTrade !== 'string') {
            throw new Error('Trade stream entry is missing its payload');
          }
          await persistTradeToDB(JSON.parse(rawTrade) as TradePayload);
        } else if (cancelIndex !== -1) {
          const rawCancel = values[cancelIndex + 1];
          if (typeof rawCancel !== 'string') {
            throw new Error('Cancellation stream entry is missing its payload');
          }
          await persistCancellation(JSON.parse(rawCancel) as CancelPayload);
        } else if (marketOrderResultIndex !== -1) {
          const rawResult = values[marketOrderResultIndex + 1];
          if (typeof rawResult !== 'string') {
            throw new Error('Market-order stream entry is missing its payload');
          }
          await finalizeMarketOrder(
            JSON.parse(rawResult) as MarketOrderResultPayload,
          );
        }
        lastId = message[0];
      }
    } catch (error) {
      if (shuttingDown) break;
      console.error('DB-WORKER stream processing failed:', error);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

export async function persistTradeToDB(trade: TradePayload): Promise<void> {
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');

    const price = new Big(String(trade.price));
    const quantity = new Big(String(trade.qty));
    if (!price.gt('0') || !quantity.gt('0')) {
      throw new Error('Trade price and quantity must be positive');
    }
    if (
      !trade.buyerOrderId ||
      !trade.sellerOrderId ||
      !trade.marketId ||
      !trade.buyerId ||
      !trade.sellerId
    ) {
      throw new Error('Trade payload is missing an order, user, or market ID');
    }

    const marketResult = await client.query(
      `SELECT symbol, base_asset_id, quote_asset_id
       FROM markets
       WHERE id = $1`,
      [trade.marketId],
    );
    const market = marketResult.rows[0];
    if (!market) {
      throw new Error(`Market ${trade.marketId} not found`);
    }

    const buyerOrderResult = await client.query(
      `SELECT price, type
       FROM orders
       WHERE id = $1 AND market_id = $2 AND side = 'BUY'
       FOR UPDATE`,
      [trade.buyerOrderId, trade.marketId],
    );
    const buyerOrder = buyerOrderResult.rows[0];
    if (!buyerOrder) {
      throw new Error(`Buy order ${trade.buyerOrderId} not found`);
    }

    const sellerOrderResult = await client.query(
      `SELECT id
       FROM orders
       WHERE id = $1 AND market_id = $2 AND side = 'SELL'
       FOR UPDATE`,
      [trade.sellerOrderId, trade.marketId],
    );
    if (!sellerOrderResult.rows[0]) {
      throw new Error(`Sell order ${trade.sellerOrderId} not found`);
    }

    const insertTrade = await client.query(
      `INSERT INTO trades
         (market_id, buyer_id, seller_id, symbol, quantity,
          buyer_order_id, seller_order_id, price)
       VALUES ($1, $2, $3, $4, $5::numeric, $6, $7, $8::numeric)
       ON CONFLICT (buyer_order_id, seller_order_id) DO NOTHING
       RETURNING id`,
      [
        trade.marketId,
        trade.buyerId,
        trade.sellerId,
        market.symbol,
        quantity.toString(),
        trade.buyerOrderId,
        trade.sellerOrderId,
        price.toString(),
      ],
    );

    if (insertTrade.rows.length === 0) {
      await client.query('COMMIT');
      return;
    }

    await client.query(
      `INSERT INTO fills
         (stock_id, market_id, price, qty, buy_order_id, sell_order_id)
       VALUES ($1, $2, $3::numeric, $4::numeric, $5, $6)`,
      [
        market.base_asset_id,
        trade.marketId,
        price.toString(),
        quantity.toString(),
        trade.buyerOrderId,
        trade.sellerOrderId,
      ],
    );

    const updatedOrders = await client.query(
      `UPDATE orders
       SET filled_qty = filled_qty + $1::numeric,
           status = CASE
             WHEN type = 'MARKET' THEN 'PARTIALLY_FILLED'
             WHEN filled_qty + $1::numeric >= qty THEN 'FILLED'
             ELSE 'PARTIALLY_FILLED'
           END
       WHERE id IN ($2, $3) AND market_id = $4`,
      [
        quantity.toString(),
        trade.buyerOrderId,
        trade.sellerOrderId,
        trade.marketId,
      ],
    );
    if (updatedOrders.rowCount !== 2) {
      throw new Error('Trade orders could not both be updated');
    }

    const totalTradeValue = price.times(quantity);
    const buyerReservedValue =
      buyerOrder.type === 'MARKET'
        ? totalTradeValue
        : new Big(String(buyerOrder.price)).times(quantity);
    const buyerBalance = await client.query(
      `UPDATE balances
       SET total_amount = total_amount - $1::numeric,
           locked_amount = locked_amount - $2::numeric
       WHERE user_id = $3 AND asset_id = $4
         AND total_amount >= $1::numeric
         AND locked_amount >= $2::numeric`,
      [
        totalTradeValue.toString(),
        buyerReservedValue.toString(),
        trade.buyerId,
        market.quote_asset_id,
      ],
    );
    if (buyerBalance.rowCount !== 1) {
      throw new Error('Buyer quote balance could not be settled');
    }

    await client.query(
      `INSERT INTO balances (user_id, asset_id, total_amount, locked_amount)
       VALUES ($1, $2, $3::numeric, 0)
       ON CONFLICT (user_id, asset_id)
       DO UPDATE SET total_amount = balances.total_amount + EXCLUDED.total_amount`,
      [trade.buyerId, market.base_asset_id, quantity.toString()],
    );

    const sellerBalance = await client.query(
      `UPDATE balances
       SET total_amount = total_amount - $1::numeric,
           locked_amount = locked_amount - $1::numeric
       WHERE user_id = $2 AND asset_id = $3
         AND total_amount >= $1::numeric
         AND locked_amount >= $1::numeric`,
      [quantity.toString(), trade.sellerId, market.base_asset_id],
    );
    if (sellerBalance.rowCount !== 1) {
      throw new Error('Seller base balance could not be settled');
    }

    await client.query(
      `INSERT INTO balances (user_id, asset_id, total_amount, locked_amount)
       VALUES ($1, $2, $3::numeric, 0)
       ON CONFLICT (user_id, asset_id)
       DO UPDATE SET total_amount = balances.total_amount + EXCLUDED.total_amount`,
      [trade.sellerId, market.quote_asset_id, totalTradeValue.toString()],
    );

    await client.query('COMMIT');
    await redisClient.publish(
      'trade-updates',
      JSON.stringify({
        type: 'TRADE_EXECUTED',
        data: {
          marketId: trade.marketId,
          symbol: market.symbol,
          price: price.toString(),
          qty: quantity.toString(),
          timeStamp: Date.now(),
        },
      }),
    );
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('[DB_WORKER] Failed to settle trade:', error);
    throw error;
  } finally {
    client.release();
  }
}

export async function finalizeMarketOrder(
  result: MarketOrderResultPayload,
): Promise<void> {
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const orderResult = await client.query(
      `SELECT id, user_id, market_id, side, type, qty, quote_amount,
              filled_qty, status
       FROM orders
       WHERE id = $1 AND user_id = $2 AND market_id = $3
       FOR UPDATE`,
      [result.orderId, result.userId, result.marketId],
    );
    const order = orderResult.rows[0];
    if (
      !order ||
      order.type !== 'MARKET' ||
      !['PENDING', 'PARTIALLY_FILLED'].includes(order.status)
    ) {
      await client.query('COMMIT');
      return;
    }

    const marketResult = await client.query(
      `SELECT base_asset_id, quote_asset_id
       FROM markets
       WHERE id = $1`,
      [result.marketId],
    );
    const market = marketResult.rows[0];
    if (!market) {
      throw new Error(`Market ${result.marketId} not found while finalizing`);
    }

    const filledQty = new Big(String(order.filled_qty));
    let unlockAmount: Big;
    let unlockAsset: string | number;
    let finalStatus: 'FILLED' | 'CANCELLED';

    if (order.side === 'BUY') {
      const spentResult = await client.query(
        `SELECT COALESCE(SUM(price * quantity), 0::numeric) AS spent
         FROM trades
         WHERE buyer_order_id = $1 AND market_id = $2`,
        [result.orderId, result.marketId],
      );
      const quoteBudget = new Big(String(order.quote_amount));
      const spent = new Big(String(spentResult.rows[0].spent));
      if (spent.gt(quoteBudget)) {
        throw new Error(`Market buy order ${result.orderId} exceeded its quote budget`);
      }
      unlockAmount = quoteBudget.minus(spent);
      unlockAsset = market.quote_asset_id;
      finalStatus = unlockAmount.eq('0') && filledQty.gt('0')
        ? 'FILLED'
        : 'CANCELLED';
    } else {
      unlockAmount = new Big(String(order.qty)).minus(filledQty);
      if (unlockAmount.lt('0')) {
        throw new Error(`Market sell order ${result.orderId} was overfilled`);
      }
      unlockAsset = market.base_asset_id;
      finalStatus = unlockAmount.eq('0') && filledQty.gt('0')
        ? 'FILLED'
        : 'CANCELLED';
    }

    if (unlockAmount.gt('0')) {
      const balanceResult = await client.query(
        `UPDATE balances
         SET locked_amount = locked_amount - $1::numeric
         WHERE user_id = $2 AND asset_id = $3
           AND locked_amount >= $1::numeric`,
        [unlockAmount.toString(), result.userId, unlockAsset],
      );
      if (balanceResult.rowCount !== 1) {
        throw new Error(
          `Reserved funds for market order ${result.orderId} could not be released`,
        );
      }
    }

    await client.query(
      `UPDATE orders
       SET qty = CASE WHEN side = 'BUY' THEN filled_qty ELSE qty END,
           status = $1
       WHERE id = $2 AND user_id = $3 AND market_id = $4`,
      [finalStatus, result.orderId, result.userId, result.marketId],
    );
    await client.query('COMMIT');
    await redisClient.publish(
      'trade-updates',
      JSON.stringify({
        type: 'MARKET_ORDER_COMPLETED',
        data: {
          orderId: result.orderId,
          marketId: result.marketId,
          status: finalStatus,
        },
      }),
    );
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('[DB_WORKER] Failed to finalize market order:', error);
    throw error;
  } finally {
    client.release();
  }
}

export async function persistCancellation(cancel: CancelPayload): Promise<void> {
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const orderResult = await client.query(
      `SELECT id, side, status, market_id, price, qty, filled_qty
       FROM orders
       WHERE id = $1 AND user_id = $2 AND market_id = $3
       FOR UPDATE`,
      [cancel.orderId, cancel.userId, cancel.marketId],
    );
    const order = orderResult.rows[0];
    if (
      !order ||
      !['PENDING', 'PARTIALLY_FILLED'].includes(order.status)
    ) {
      await client.query('COMMIT');
      return;
    }

    const marketResult = await client.query(
      `SELECT base_asset_id, quote_asset_id
       FROM markets
       WHERE id = $1`,
      [cancel.marketId],
    );
    const market = marketResult.rows[0];
    if (!market) {
      throw new Error(`Market ${cancel.marketId} not found while cancelling`);
    }

    const remainingQty = new Big(String(order.qty)).minus(
      String(order.filled_qty),
    );
    const unlockAmount =
      order.side === 'BUY'
        ? new Big(String(order.price)).times(remainingQty)
        : remainingQty;
    const unlockAsset =
      order.side === 'BUY' ? market.quote_asset_id : market.base_asset_id;
    const balanceResult = await client.query(
      `UPDATE balances
       SET locked_amount = locked_amount - $1::numeric
       WHERE user_id = $2 AND asset_id = $3
         AND locked_amount >= $1::numeric`,
      [unlockAmount.toString(), cancel.userId, unlockAsset],
    );
    if (balanceResult.rowCount !== 1) {
      throw new Error(`Reserved funds for order ${cancel.orderId} could not be unlocked`);
    }

    await client.query(
      `UPDATE orders
       SET status = 'CANCELLED'
       WHERE id = $1 AND user_id = $2 AND market_id = $3`,
      [cancel.orderId, cancel.userId, cancel.marketId],
    );
    await client.query('COMMIT');
    await redisClient.publish(
      'trade-updates',
      JSON.stringify({
        type: 'ORDER_CANCELLED',
        data: { orderId: cancel.orderId, marketId: cancel.marketId },
      }),
    );
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('[DB_WORKER] Failed to cancel order:', error);
    throw error;
  } finally {
    client.release();
  }
}

async function shutdownDbWorker(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[DB_WORKER] Received ${signal}, shutting down gracefully...`);
  try {
    redisClient.disconnect();
    await dbPool.end();
  } catch (error) {
    console.error('[DB_WORKER] Shutdown error:', error);
  }
  process.exit(0);
}

if (process.env.NODE_ENV !== 'test') {
  process.on('SIGTERM', () => void shutdownDbWorker('SIGTERM'));
  process.on('SIGINT', () => void shutdownDbWorker('SIGINT'));
  void processTradeStream();
}
