import Big from 'big.js';
import {redisClient} from '../config/redis.js';
import {engine, type Order} from '../engine/orderbook.js';
import {dbPool} from '../config/db.js';

let shuttingDown = false;

async function syncEngineCache(){
    console.log("WORKER Pre-Loading engine memory from db...");
    while (!shuttingDown) {
        let client;
        try {
            client = await dbPool.connect();
            const queryText = `
            SELECT b.user_id , s.symbol, b.total_amount , b.locked_amount
            FROM balances b
            JOIN stocks s ON b.asset_id = s.id;
            `;
            const result = await client.query(queryText);

            for(const row of result.rows){
                const {user_id , symbol , total_amount , locked_amount} = row;

                engine.initializeUserSpace(user_id.toString(), symbol);
                engine.balances[user_id.toString()]![symbol] = {
                    available: new Big(total_amount).minus(locked_amount).toString(),
                    locked: new Big(locked_amount).toString(),
                };
            }
            console.log("WORKER In-memory DB populated successfully.");
            return;
        } catch(error) {
            console.error("WORKER failed to populate in-memory db engine; retrying...", error);
            await new Promise(res => setTimeout(res, 2000));
        } finally {
            client?.release();
        }
    }
}

async function storeAndPublishOrderBook(marketId: string, symbol: string) {
    const snapshot = {
        ...engine.getDepthSnapshot(marketId),
        symbol
    };
    const serializedSnapshot = JSON.stringify(snapshot);

    await redisClient.set(`orderbook:${marketId}`, serializedSnapshot);
    await redisClient.publish(
        'orderbook-updates',
        JSON.stringify({
            type: 'ORDERBOOK_SNAPSHOT',
            data: snapshot
        })
    );
}

async function processOrderStream()  {
    console.log("Worker Listening for orders on Redis stream 'orders:queue'...");

    let lastId = '$';

    while(!shuttingDown) {
        try {
            const stream = await redisClient.xread('BLOCK', 0, 'STREAMS', 'orders:queue', lastId);

            if(stream) {
                const messages = stream[0]?.[1] ?? [];

                for(const message of messages) {
                    lastId = message[0];
                    const filedValues = message[1];

                    const orderDataIndex = filedValues.indexOf('orderData');
                    const cancelDataIndex = filedValues.indexOf('cancelData');


                    if(orderDataIndex !== -1) {
                        const rawOrder = filedValues[orderDataIndex+1];
                        const orderPayload = JSON.parse(rawOrder as string) as Order & {
                            stockId: string;
                            marketSymbol?: string;
                            quoteAmount?: string | null;
                            qtyPrecision: number;
                        };
                        const marketId = String(orderPayload.marketId);
                        const marketSymbol = String(orderPayload.marketSymbol ?? marketId);

                        console.log(`WORKER Pulled ${orderPayload.side} Order from Queue : ${orderPayload.qty} @ $${orderPayload.price}`);

                        const matches =
                            orderPayload.type === 'MARKET'
                                ? engine.executeMarketOrder({
                                    id: String(orderPayload.id),
                                    userId: String(orderPayload.userId),
                                    marketId,
                                    side: orderPayload.side,
                                    qty: String(orderPayload.qty),
                                    ...(orderPayload.quoteAmount
                                        ? { quoteAmount: orderPayload.quoteAmount }
                                        : {}),
                                    qtyPrecision: Number(orderPayload.qtyPrecision),
                                })
                                : (() => {
                                    engine.addOrder({
                                        ...orderPayload,
                                        id: String(orderPayload.id),
                                        userId: String(orderPayload.userId),
                                        marketId,
                                        price: String(orderPayload.price),
                                        qty: String(orderPayload.qty),
                                        filled: String(orderPayload.filled ?? '0')
                                    });
                                    return engine.matchOrders(marketId);
                                })();

                        if(matches.length >0) {
                            console.log(`[WORKER] MATCH FOUND! Executed ${matches.length} trades.`);
                            
                            //push each match to a new stream for the DB to process
                            for(const match of matches) {
                                //combining match details with stockId from the original order
                                const tradePayload = {
                                    ...match,
                                    stockId: orderPayload.stockId,
                                    marketId
                                };

                                //sending the combined payload to redis\
                                await redisClient.xadd(
                                    'trades:queue',
                                    '*',
                                    'tradeData',
                                    JSON.stringify(tradePayload)
                                );
                            }
                        }else {
                            console.log(
                                orderPayload.type === 'MARKET'
                                    ? '[WORKER] Market order found no liquidity; its unfilled amount will be released.'
                                    : '[WORKER] Order resting in book.'
                            );
                        }

                        if (orderPayload.type === 'MARKET') {
                            await redisClient.xadd(
                                'trades:queue',
                                '*',
                                'marketOrderResult',
                                JSON.stringify({
                                    orderId: String(orderPayload.id),
                                    userId: String(orderPayload.userId),
                                    marketId,
                                })
                            );
                        }

                        await storeAndPublishOrderBook(marketId, marketSymbol);

                    }

                    //A CANCEL REQUEST ARRIVED

                        else if(cancelDataIndex !== -1){
                            const rawCancel =  filedValues[cancelDataIndex +1];
                            if (rawCancel === undefined) {
                                console.error('[WORKER] Cancel request is missing payload.');
                                continue;
                            }
                            const cancelPayload = JSON.parse(rawCancel);

                            console.log(`[WORKER] Pulled CANCEL Request for Order ID: ${cancelPayload.orderId}`);

                            try {
                                const side = cancelPayload.side === 'BUY' || cancelPayload.side === 'SELL'
                                    ? cancelPayload.side
                                    : undefined;
                                const marketId = cancelPayload.marketId
                                    ? String(cancelPayload.marketId)
                                    : undefined;
                                const cancelled = engine.cancelOrder(
                                    String(cancelPayload.orderId),
                                    side,
                                    marketId
                                );
                                if (!cancelled) {
                                    console.warn(`[WORKER] Order ${cancelPayload.orderId} was not resting in memory.`);
                                }
                                await redisClient.xadd(
                                    'trades:queue',
                                    '*',
                                    'cancelData',
                                    JSON.stringify(cancelPayload)
                                );
                                if (marketId) {
                                    const marketResult = await dbPool.query(
                                        'SELECT symbol FROM markets WHERE id = $1',
                                        [marketId]
                                    );
                                    const marketSymbol = marketResult.rows[0]?.symbol;
                                    if (marketSymbol) {
                                        await storeAndPublishOrderBook(marketId, marketSymbol);
                                    }
                                }
                                console.log(`[WORKER] Cancel request processed for order ${cancelPayload.orderId}.`);
                            }catch(err:any) {
                                console.error(`[WORKER] Failed to cancel order in memory:` , err.message);
                            }
                        }
                }
            }
        }catch (error) {
            if (shuttingDown) break;
            console.error("[WORKER] Redis Stream processing error:", error);
            await new Promise(res => setTimeout(res,1000));
        }
    }
}

//this will be used to restore the order array when page refreshes
async function hydratedOrderbookOnBoot() {
    console.log("Worker Booting up.... Hydrating starts from PostgreSQL");
    const maxAttempts = 5;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (shuttingDown) return;
        let client;
        try {
            client = await dbPool.connect();
            //fetch only open orders, sorted by type to maintain price-time priority
            const result = await client.query(`
                SELECT o.id, o.user_id, o.market_id, o.price, o.qty,
                       o.filled_qty, o.side, o.type
                FROM orders o
                JOIN markets m ON m.id = o.market_id AND m.status = 'ACTIVE'
                WHERE o.status IN ('PENDING','PARTIALLY_FILLED')
                  AND o.type = 'LIMIT'
                ORDER BY o.created_at ASC
            `);

            //injecting them quietly into the meomry arrays
            for(const row of result.rows){
                engine.restoreRestingOrder(row);
            }

            const markets = await client.query(
                `SELECT id, symbol
                 FROM markets
                 WHERE status = 'ACTIVE'`
            );
            for (const market of markets.rows) {
                await storeAndPublishOrderBook(String(market.id), market.symbol);
            }

            console.log(`WORKER Hydration complete. Restored ${result.rows.length} resting orders to memory.`);
            return;
        }catch(error){
            if (attempt === maxAttempts) {
                console.error("FATAL-> failed to hydrate orderbook",error);
                process.exit(1);
            }
            console.warn(`[WORKER] Hydration attempt ${attempt}/${maxAttempts} failed; retrying...`, error);
            await new Promise(res => setTimeout(res, 2000));
        }finally{
            client?.release();
        }
    }
}

async function shutdownWorker(signal: NodeJS.Signals): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[WORKER] Received ${signal}, shutting down gracefully...`);
    try {
        redisClient.disconnect();
        await dbPool.end();
    } catch (error) {
        console.error('[WORKER] Shutdown error:', error);
    }
    process.exit(0);
}

process.on('SIGTERM', () => void shutdownWorker('SIGTERM'));
process.on('SIGINT', () => void shutdownWorker('SIGINT'));

//Start the process
 async function startWorker() {
        await syncEngineCache();
     await hydratedOrderbookOnBoot();
        await processOrderStream();
    }

    void startWorker();