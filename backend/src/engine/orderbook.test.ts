import { describe, expect, it } from 'vitest';
import { OrderbookEngine, type Order } from './orderbook.js';

function order(
  id: string,
  marketId: string,
  side: Order['side'],
  price: string,
  qty: string,
): Order {
  return {
    id,
    userId: `user-${id}`,
    marketId,
    price,
    qty,
    filled: '0',
    side,
    type: 'LIMIT',
  };
}

describe('OrderbookEngine', () => {
  it('keeps depth and matching isolated by market', () => {
    const engine = new OrderbookEngine();
    engine.addOrder(order('btc-ask', '1', 'SELL', '65000', '0.1'));
    engine.addOrder(order('eth-bid', '2', 'BUY', '1700', '1'));

    expect(engine.getDepthSnapshot('1').asks).toEqual([
      { price: '65000', totalQty: '0.1' },
    ]);
    expect(engine.getDepthSnapshot('1').bids).toEqual([]);
    expect(engine.getDepthSnapshot('2').bids).toEqual([
      { price: '1700', totalQty: '1' },
    ]);
    expect(engine.matchOrders('1')).toEqual([]);
  });

  it('matches decimal partial quantities and leaves only the remainder', () => {
    const engine = new OrderbookEngine();
    engine.addOrder(order('ask', '2', 'SELL', '100', '0.03'));
    engine.addOrder(order('bid', '2', 'BUY', '101', '0.01'));

    expect(engine.matchOrders('2')).toMatchObject([
      {
        marketId: '2',
        buyerOrderId: 'bid',
        sellerOrderId: 'ask',
        price: '100',
        qty: '0.01',
        buyerFilledAll: true,
        sellerFilledAll: false,
      },
    ]);
    expect(engine.getDepthSnapshot('2')).toEqual({
      marketId: '2',
      bids: [],
      asks: [{ price: '100', totalQty: '0.02' }],
    });
  });

  it('cancels only the requested market-side order', () => {
    const engine = new OrderbookEngine();
    engine.addOrder(order('same-id', '1', 'SELL', '100', '1'));
    engine.addOrder(order('same-id', '2', 'SELL', '200', '2'));

    expect(engine.cancelOrder('same-id', 'SELL', '1')).toBe(true);
    expect(engine.getDepthSnapshot('1').asks).toEqual([]);
    expect(engine.getDepthSnapshot('2').asks).toEqual([
      { price: '200', totalQty: '2' },
    ]);
  });

  it('executes a market buy against the cheapest asks within its quote budget', () => {
    const engine = new OrderbookEngine();
    engine.addOrder(order('ask-100', '3', 'SELL', '100', '0.5'));
    engine.addOrder(order('ask-110', '3', 'SELL', '110', '1'));

    const matches = engine.executeMarketOrder({
      id: 'market-buy',
      userId: 'buyer',
      marketId: '3',
      side: 'BUY',
      qty: '0',
      quoteAmount: '80',
      qtyPrecision: 6,
    });

    expect(matches).toMatchObject([
      {
        buyerOrderId: 'market-buy',
        sellerOrderId: 'ask-100',
        price: '100',
        qty: '0.5',
      },
      {
        buyerOrderId: 'market-buy',
        sellerOrderId: 'ask-110',
        price: '110',
        qty: '0.272727',
      },
    ]);
    expect(engine.getDepthSnapshot('3').asks).toEqual([
      { price: '110', totalQty: '0.727273' },
    ]);
    expect(engine.getDepthSnapshot('3').bids).toEqual([]);
  });

  it('executes a market sell against the highest bids and does not rest the remainder', () => {
    const engine = new OrderbookEngine();
    engine.addOrder(order('bid-110', '4', 'BUY', '110', '0.2'));
    engine.addOrder(order('bid-100', '4', 'BUY', '100', '0.4'));

    const matches = engine.executeMarketOrder({
      id: 'market-sell',
      userId: 'seller',
      marketId: '4',
      side: 'SELL',
      qty: '0.5',
      qtyPrecision: 6,
    });

    expect(matches).toMatchObject([
      {
        buyerOrderId: 'bid-110',
        sellerOrderId: 'market-sell',
        price: '110',
        qty: '0.2',
      },
      {
        buyerOrderId: 'bid-100',
        sellerOrderId: 'market-sell',
        price: '100',
        qty: '0.3',
      },
    ]);
    expect(engine.getDepthSnapshot('4').bids).toEqual([
      { price: '100', totalQty: '0.1' },
    ]);
  });

  it('returns no fills for a market order when the opposite book is empty', () => {
    const engine = new OrderbookEngine();

    expect(
      engine.executeMarketOrder({
        id: 'market-buy',
        userId: 'buyer',
        marketId: '5',
        side: 'BUY',
        qty: '0',
        quoteAmount: '25',
        qtyPrecision: 6,
      }),
    ).toEqual([]);
  });
  it('uses the resting bid price when an incoming sell order crosses it', () => {
    const engine = new OrderbookEngine();
    engine.addOrder(order('resting-bid', '6', 'BUY', '105', '1'));
    engine.addOrder(order('incoming-ask', '6', 'SELL', '100', '1'));

    const matches = engine.matchOrders('6', 'incoming-ask');

    expect(matches).toMatchObject([
      {
        buyerOrderId: 'resting-bid',
        sellerOrderId: 'incoming-ask',
        price: '105',
        qty: '1',
      },
    ]);
  });

  it('prevents self-trading by cancelling the incoming limit order', () => {
    const engine = new OrderbookEngine();
    engine.addOrder({
      ...order('resting-ask', '7', 'SELL', '100', '1'),
      userId: 'same-user',
    });
    engine.addOrder({
      ...order('incoming-bid', '7', 'BUY', '110', '1'),
      userId: 'same-user',
    });

    expect(engine.matchOrders('7', 'incoming-bid')).toEqual([]);
    expect(engine.drainSelfTradeCancellations()).toEqual([
      {
        orderId: 'incoming-bid',
        userId: 'same-user',
        marketId: '7',
        side: 'BUY',
      },
    ]);
    expect(engine.getDepthSnapshot('7').bids).toEqual([]);
    expect(engine.getDepthSnapshot('7').asks).toEqual([
      { price: '100', totalQty: '1' },
    ]);
  });

});
