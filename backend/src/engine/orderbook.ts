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
}

export class OrderbookEngine {
  private readonly books = new Map<string, MarketBook>();
  public balances: UserBalances = {};

  constructor() {
    console.log('Core Orderbook Engine is initiated in memory');
  }

  private getBook(marketId: string): MarketBook {
    let book = this.books.get(marketId);
    if (!book) {
      book = { bids: [], asks: [] };
      this.books.set(marketId, book);
    }
    return book;
  }

  private sortBook(book: MarketBook): void {
    book.bids.sort((a, b) => new Big(b.price).cmp(a.price));
    book.asks.sort((a, b) => new Big(a.price).cmp(b.price));
  }

  public initializeUserSpace(userId: string, symbol: string): void {
    if (!this.balances[userId]) {
      this.balances[userId] = {};
    }
    if (!this.balances[userId][symbol]) {
      this.balances[userId][symbol] = { available: '0', locked: '0' };
    }
  }

  public addOrder(order: Order): void {
    order.price = new Big(order.price).toString();
    order.qty = new Big(order.qty).toString();
    order.filled = new Big(order.filled).toString();
    const book = this.getBook(order.marketId);
    (order.side === 'BUY' ? book.bids : book.asks).push(order);
    this.sortBook(book);
  }

  public matchOrders(marketId: string): MatchResult[] {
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
      const bidRemaining = new Big(bestBid.qty).minus(bestBid.filled);
      const askRemaining = new Big(bestAsk.qty).minus(bestAsk.filled);
      const matchQuantity = bidRemaining.lte(askRemaining)
        ? bidRemaining
        : askRemaining;
      const matchPrice = bestAsk.price;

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

      if (new Big(bestBid.filled).eq(bestBid.qty)) book.bids.shift();
      if (new Big(bestAsk.filled).eq(bestAsk.qty)) book.asks.shift();
    }

    return matches;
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
    const book = this.getBook(order.marketId);
    this.sortBook(book);
    const matches: MatchResult[] = [];

    if (order.side === 'BUY') {
      if (!order.quoteAmount) {
        throw new Error('Market buy orders require a quote amount');
      }

      let remainingQuote = new Big(order.quoteAmount);
      let totalFilled = new Big('0');
      while (remainingQuote.gt('0') && book.asks[0]) {
        const bestAsk = book.asks[0];
        const askRemaining = new Big(bestAsk.qty).minus(bestAsk.filled);
        const affordableQty = remainingQuote
          .div(bestAsk.price)
          .round(order.qtyPrecision, Big.roundDown);
        const matchQuantity = affordableQty.lte(askRemaining)
          ? affordableQty
          : askRemaining;
        if (!matchQuantity.gt('0')) break;

        bestAsk.filled = new Big(bestAsk.filled).plus(matchQuantity).toString();
        totalFilled = totalFilled.plus(matchQuantity);
        remainingQuote = remainingQuote.minus(
          new Big(bestAsk.price).times(matchQuantity),
        );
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
        if (new Big(bestAsk.filled).eq(bestAsk.qty)) book.asks.shift();
      }
    } else {
      let remainingQty = new Big(order.qty);
      let totalFilled = new Big('0');
      while (remainingQty.gt('0') && book.bids[0]) {
        const bestBid = book.bids[0];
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
        if (new Big(bestBid.filled).eq(bestBid.qty)) book.bids.shift();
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

    for (const [, book] of books) {
      if (!book) continue;
      const queues = side
        ? [side === 'BUY' ? book.bids : book.asks]
        : [book.bids, book.asks];
      for (const queue of queues) {
        const orderIndex = queue.findIndex((order) => order.id === orderId);
        if (orderIndex !== -1) {
          queue.splice(orderIndex, 1);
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
    });
  }
}

export const engine = new OrderbookEngine();
