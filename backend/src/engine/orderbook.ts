import Big from 'big.js';

export interface Order {
  id: string;
  userId: string;
  marketId: string;
  price: string;
  qty: string;
  filled: string;
  side: 'BUY' | 'SELL';
  type: 'LIMIT' | 'MARKET';
  createdAt?: string;
}

export interface AssetBalances {
  [symbol: string]: {
    available: string;
    locked: string;
  };
}

export interface UserBalances {
  [userId: string]: AssetBalances;
}

export interface MatchResult {
  marketId: string;
  buyerOrderId: string;
  sellerOrderId: string;
  buyerId: string;
  sellerId: string;
  price: string;
  qty: string;
  buyerFilledAll: boolean;
  sellerFilledAll: boolean;
  buyerTotalFilled: string;
  sellerTotalFilled: string;
}

type MarketBook = {
  bids: Order[];
  asks: Order[];
};

interface RestingOrderRow {
  id: string | number;
  user_id: string | number;
  market_id: string | number;
  price: string | number;
  qty: string | number;
  filled_qty: string | number | null;
  side: Order['side'];
  type: Order['type'];
  created_at?: string | Date;
}

type Priority = {
  createdAt: number;
  sequence: number;
};


function roundedQuoteValue(price: Big, quantity: Big): Big {
  return price.times(quantity).round(8, Big.roundHalfUp);
}

function maxAffordableQuantity(
  price: Big,
  quoteBudget: Big,
  availableQuantity: Big,
  quantityPrecision: number,
): Big {
  const scale = new Big(10).pow(quantityPrecision);
  let high = quoteBudget
    .div(price)
    .times(scale)
    .round(0, Big.roundDown);
  const availableUnits = availableQuantity
    .times(scale)
    .round(0, Big.roundDown);

  if (high.gt(availableUnits)) high = availableUnits;

  let low = new Big(0);
  while (low.lt(high)) {
    const middle = low.plus(high).plus(1).div(2).round(0, Big.roundDown);
    const candidate = middle.div(scale);
    if (roundedQuoteValue(price, candidate).lte(quoteBudget)) {
      low = middle;
    } else {
      high = middle.minus(1);
    }
  }

  return low.div(scale);
}

export class OrderbookEngine {
  private readonly books = new Map<string, MarketBook>();
  private readonly priorities = new Map<string, Priority>();
  private nextSequence = 0;
  private readonly selfTradeCancellations: Array<{
    orderId: string;
    userId: string;
    marketId: string;
    side: 'BUY' | 'SELL';
  }> = [];
  public balances: UserBalances = {};

  constructor() {
    console.log('[ENGINE] In-memory order book initialized.');
  }

  private orderKey(marketId: string, orderId: string): string {
    return `${marketId}:${orderId}`;
  }

  private getBook(marketId: string): MarketBook {
    let book = this.books.get(marketId);
    if (!book) {
      book = { bids: [], asks: [] };
      this.books.set(marketId, book);
    }
    return book;
  }

  private getPriority(order: Order): Priority {
    const key = this.orderKey(order.marketId, order.id);
    let priority = this.priorities.get(key);
    if (!priority) {
      const parsed = order.createdAt ? new Date(order.createdAt).getTime() : NaN;
      priority = {
        createdAt: Number.isFinite(parsed) ? parsed : Date.now(),
        sequence: this.nextSequence++,
      };
      this.priorities.set(key, priority);
    }
    return priority;
  }

  private comparePriority(a: Order, b: Order): number {
    const pa = this.getPriority(a);
    const pb = this.getPriority(b);
    return pa.createdAt - pb.createdAt || pa.sequence - pb.sequence;
  }

  private sortBook(book: MarketBook): void {
    book.bids.sort((a, b) => {
      const priceOrder = new Big(b.price).cmp(a.price);
      return priceOrder || this.comparePriority(a, b);
    });
    book.asks.sort((a, b) => {
      const priceOrder = new Big(a.price).cmp(b.price);
      return priceOrder || this.comparePriority(a, b);
    });
  }

  private validateOrder(order: Order): void {
    if (
      !order.id ||
      !order.userId ||
      !order.marketId ||
      (order.side !== 'BUY' && order.side !== 'SELL') ||
      order.type !== 'LIMIT'
    ) {
      throw new Error('Invalid resting limit order');
    }

    const price = new Big(order.price);
    const qty = new Big(order.qty);
    const filled = new Big(order.filled);

    if (!price.gt('0') || !qty.gt('0') || filled.lt('0') || filled.gte(qty)) {
      throw new Error('Limit order price, quantity, or filled quantity is invalid');
    }
  }

  public initializeUserSpace(userId: string, symbol: string): void {
    if (!this.balances[userId]) this.balances[userId] = {};
    if (!this.balances[userId][symbol]) {
      this.balances[userId][symbol] = { available: '0', locked: '0' };
    }
  }

  public addOrder(order: Order): boolean {
    this.validateOrder(order);

    const book = this.getBook(order.marketId);
    if (
      book.bids.some((item) => item.id === order.id) ||
      book.asks.some((item) => item.id === order.id)
    ) {
      return false;
    }

    const normalized: Order = {
      ...order,
      price: new Big(order.price).toString(),
      qty: new Big(order.qty).toString(),
      filled: new Big(order.filled).toString(),
    };

    this.getPriority(normalized);
    (normalized.side === 'BUY' ? book.bids : book.asks).push(normalized);
    this.sortBook(book);
    return true;
  }

  public matchOrders(
    marketId: string,
    incomingOrderId?: string,
  ): MatchResult[] {
    const book = this.getBook(marketId);
    this.sortBook(book);
    const matches: MatchResult[] = [];

    while (
      book.bids[0] &&
      book.asks[0] &&
      new Big(book.bids[0].price).gte(book.asks[0].price)
    ) {
      const bestBid = book.bids[0];
      const bestAsk = book.asks[0];
      if (bestBid.userId === bestAsk.userId) {
        const cancelledOrder =
          incomingOrderId === bestBid.id
            ? bestBid
            : incomingOrderId === bestAsk.id
              ? bestAsk
              : this.comparePriority(bestBid, bestAsk) > 0
                ? bestBid
                : bestAsk;

        this.cancelOrder(cancelledOrder.id, cancelledOrder.side, marketId);
        this.selfTradeCancellations.push({
          orderId: cancelledOrder.id,
          userId: cancelledOrder.userId,
          marketId,
          side: cancelledOrder.side,
        });
        continue;
      }

      const bidRemaining = new Big(bestBid.qty).minus(bestBid.filled);
      const askRemaining = new Big(bestAsk.qty).minus(bestAsk.filled);
      const matchQuantity = bidRemaining.lte(askRemaining)
        ? bidRemaining
        : askRemaining;

      const maker =
        incomingOrderId === bestBid.id
          ? bestAsk
          : incomingOrderId === bestAsk.id
            ? bestBid
            : this.comparePriority(bestBid, bestAsk) <= 0
              ? bestBid
              : bestAsk;
      const matchPrice = maker.price;

      bestBid.filled = new Big(bestBid.filled).plus(matchQuantity).toString();
      bestAsk.filled = new Big(bestAsk.filled).plus(matchQuantity).toString();

      matches.push({
        marketId,
        buyerOrderId: bestBid.id,
        sellerOrderId: bestAsk.id,
        buyerId: bestBid.userId,
        sellerId: bestAsk.userId,
        price: matchPrice,
        qty: matchQuantity.toString(),
        buyerFilledAll: new Big(bestBid.filled).eq(bestBid.qty),
        sellerFilledAll: new Big(bestAsk.filled).eq(bestAsk.qty),
        buyerTotalFilled: bestBid.filled,
        sellerTotalFilled: bestAsk.filled,
      });

      if (new Big(bestBid.filled).eq(bestBid.qty)) {
        book.bids.shift();
        this.priorities.delete(this.orderKey(marketId, bestBid.id));
      }
      if (new Big(bestAsk.filled).eq(bestAsk.qty)) {
        book.asks.shift();
        this.priorities.delete(this.orderKey(marketId, bestAsk.id));
      }
    }

    return matches;
  }

  public drainSelfTradeCancellations(): Array<{
    orderId: string;
    userId: string;
    marketId: string;
    side: 'BUY' | 'SELL';
  }> {
    return this.selfTradeCancellations.splice(0);
  }

  public executeMarketOrder(
    order: {
      id: string;
      userId: string;
      marketId: string;
      side: 'BUY' | 'SELL';
      qty: string;
      quoteAmount?: string;
      qtyPrecision: number;
    },
  ): MatchResult[] {
    if (
      !order.id ||
      !order.userId ||
      !order.marketId ||
      !Number.isInteger(order.qtyPrecision) ||
      order.qtyPrecision < 0 ||
      order.qtyPrecision > 18
    ) {
      throw new Error('Invalid market order');
    }

    const book = this.getBook(order.marketId);
    this.sortBook(book);
    const matches: MatchResult[] = [];

    if (order.side === 'BUY') {
      if (!order.quoteAmount || !new Big(order.quoteAmount).gt('0')) {
        throw new Error('Market buy orders require a positive quote amount');
      }

      let remainingQuote = new Big(order.quoteAmount);
      let totalFilled = new Big('0');

      while (remainingQuote.gt('0') && book.asks[0]) {
        const bestAsk = book.asks[0];
        if (bestAsk.userId === order.userId) break;
        const askRemaining = new Big(bestAsk.qty).minus(bestAsk.filled);
        const matchQuantity = maxAffordableQuantity(
          new Big(bestAsk.price),
          remainingQuote,
          askRemaining,
          order.qtyPrecision,
        );

        if (!matchQuantity.gt('0')) break;

        const tradeValue = roundedQuoteValue(
          new Big(bestAsk.price),
          matchQuantity,
        );
        bestAsk.filled = new Big(bestAsk.filled).plus(matchQuantity).toString();
        totalFilled = totalFilled.plus(matchQuantity);
        remainingQuote = remainingQuote.minus(tradeValue);

        matches.push({
          marketId: order.marketId,
          buyerOrderId: order.id,
          sellerOrderId: bestAsk.id,
          buyerId: order.userId,
          sellerId: bestAsk.userId,
          price: bestAsk.price,
          qty: matchQuantity.toString(),
          buyerFilledAll: remainingQuote.eq('0'),
          sellerFilledAll: new Big(bestAsk.filled).eq(bestAsk.qty),
          buyerTotalFilled: totalFilled.toString(),
          sellerTotalFilled: bestAsk.filled,
        });

        if (new Big(bestAsk.filled).eq(bestAsk.qty)) {
          book.asks.shift();
          this.priorities.delete(this.orderKey(order.marketId, bestAsk.id));
        }
      }
    } else {
      const requestedQty = new Big(order.qty);
      if (!requestedQty.gt('0')) {
        throw new Error('Market sell orders require a positive quantity');
      }

      let remainingQty = requestedQty;
      let totalFilled = new Big('0');

      while (remainingQty.gt('0') && book.bids[0]) {
        const bestBid = book.bids[0];
        if (bestBid.userId === order.userId) break;
        const bidRemaining = new Big(bestBid.qty).minus(bestBid.filled);
        const matchQuantity = remainingQty.lte(bidRemaining)
          ? remainingQty
          : bidRemaining;

        bestBid.filled = new Big(bestBid.filled).plus(matchQuantity).toString();
        remainingQty = remainingQty.minus(matchQuantity);
        totalFilled = totalFilled.plus(matchQuantity);

        matches.push({
          marketId: order.marketId,
          buyerOrderId: bestBid.id,
          sellerOrderId: order.id,
          buyerId: bestBid.userId,
          sellerId: order.userId,
          price: bestBid.price,
          qty: matchQuantity.toString(),
          buyerFilledAll: new Big(bestBid.filled).eq(bestBid.qty),
          sellerFilledAll: remainingQty.eq('0'),
          buyerTotalFilled: bestBid.filled,
          sellerTotalFilled: totalFilled.toString(),
        });

        if (new Big(bestBid.filled).eq(bestBid.qty)) {
          book.bids.shift();
          this.priorities.delete(this.orderKey(order.marketId, bestBid.id));
        }
      }
    }

    return matches;
  }

  public cancelOrder(
    orderId: string,
    side?: 'BUY' | 'SELL',
    marketId?: string,
  ): boolean {
    const books = marketId
      ? [[marketId, this.books.get(marketId)] as const]
      : [...this.books.entries()];

    for (const [bookMarketId, book] of books) {
      if (!book) continue;
      const queues = side
        ? [side === 'BUY' ? book.bids : book.asks]
        : [book.bids, book.asks];

      for (const queue of queues) {
        const orderIndex = queue.findIndex((order) => order.id === orderId);
        if (orderIndex !== -1) {
          queue.splice(orderIndex, 1);
          this.priorities.delete(this.orderKey(bookMarketId, orderId));
          return true;
        }
      }
    }

    return false;
  }

  public getDepthSnapshot(marketId: string): {
    marketId: string;
    bids: Array<{ price: string; totalQty: string }>;
    asks: Array<{ price: string; totalQty: string }>;
  } {
    const book = this.getBook(marketId);
    const aggregate = (orders: Order[]) => {
      const levels = new Map<string, Big>();
      for (const order of orders) {
        const remainingQty = new Big(order.qty).minus(order.filled);
        if (remainingQty.gt('0')) {
          levels.set(
            order.price,
            (levels.get(order.price) ?? new Big('0')).plus(remainingQty),
          );
        }
      }
      return [...levels.entries()].map(([price, totalQty]) => ({
        price,
        totalQty: totalQty.toString(),
      }));
    };

    return {
      marketId,
      bids: aggregate(book.bids).sort((a, b) => new Big(b.price).cmp(a.price)),
      asks: aggregate(book.asks).sort((a, b) => new Big(a.price).cmp(b.price)),
    };
  }

  public getAllBooks(): Record<string, MarketBook> {
    return Object.fromEntries(
      [...this.books.entries()].map(([marketId, book]) => [
        marketId,
        { bids: [...book.bids], asks: [...book.asks] },
      ]),
    );
  }

  public restoreRestingOrder(order: RestingOrderRow): void {
    this.addOrder({
      id: String(order.id),
      userId: String(order.user_id),
      marketId: String(order.market_id),
      price: String(order.price),
      qty: String(order.qty),
      filled: String(order.filled_qty ?? '0'),
      side: order.side,
      type: order.type,
      ...(order.created_at
        ? { createdAt: (order.created_at instanceof Date ? order.created_at : new Date(String(order.created_at))).toISOString() }
        : {}),
    });
  }
}

export const engine = new OrderbookEngine();
