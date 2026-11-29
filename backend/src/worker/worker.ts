import {redisClient} from '../config/redis.js';
import {engine, OrderbookEngine} from '../engine/orderbook.js';
import {dbPool} from '../config/db.js';

async function syncEngineCache(){
    console.log("WORKER Pre-Loading engine memory from db...");
    while (true) {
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
                    available: parseFloat(total_amount) - parseFloat(locked_amount),
                    locked: parseFloat(locked_amount),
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

async function processOrderStream()  {
    console.log("Worker Listening for orders on Redis stream 'orders:queue'...");

    let lastId = '$';

    while(true) {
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
                        const orderPayload = JSON.parse(rawOrder as string);

                        console.log(`WORKER Pulled ${orderPayload.side} Order from Queue : ${orderPayload.qty} @ $${orderPayload.price}`);

                        if(orderPayload.side === 'BUY'){
                            engine.bids.push(orderPayload);
                        }else {
                            engine.asks.push(orderPayload);
                        }

                        const matches = engine.matchOrders();

                        if(matches.length >0) {
                            console.log(`[WORKER] MATCH FOUND! Executed ${matches.length} trades.`);
                            
                            //push each match to a new stream for the DB to process
                            for(const match of matches) {
                                //combining match details with stockId from the original order
                                const tradePayload = {
                                    ...match,
                                    stockId: orderPayload.stockId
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
                            console.log(`[WORKER] Order resting in book.`);
                        }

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
                                engine.cancelOrder(cancelPayload.orderId, cancelPayload.symbol);
                                console.log(`[WORKER] Successfully removed Order ${cancelPayload.orderId} from memory.`);
                            }catch(err:any) {
                                console.error(`[WORKER] Failed to cancel order in memory:` , err.message);
                            }
                        }
                }
            }
        }catch (error) {
            console.error("[WORKER] Redis Stream processing error:", error);
            await new Promise(res => setTimeout(res,1000));
        }
    }
}

//this will be used to restore the order array when page refreshes
async function hydratedOrderbookOnBoot() {
    console.log("Worker Booting up.... Hydrating starts from PostgreSQL");
    const client = await dbPool.connect();

    try {
        //fetch only open orders, sorted by type to maintain price-time priority
        const result = await client.query(`
            SELECT id,user_id,price,qty , filled_qty , side , type
            FROM orders
            WHERE status IN ('PENDING','PARTIALLY_FILLED')
            ORDER BY created_at ASC
        `);

        //injecting them quietly  into the meomry arrays 
        for(const row of result.rows){
            engine.restoreRestingOrder(row);
        }

        console.log(`WORKER Hydration complete. Restored ${result.rows.length} resting orders to memory.`);
    }catch(error){
        console.error("FATAL-> failed to hydrate orderbook",error);
        process.exit(1);
    }finally{
        client.release();
    }
}
//Start the process
 async function startWorker() {
        await syncEngineCache();
        await hydratedOrderbookOnBoot();
        await processOrderStream();
    }

    startWorker();