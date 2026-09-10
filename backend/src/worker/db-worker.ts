import {redisClient} from '../config/redis.js';
import {dbPool}  from '../config/db.js';

async function processTradeStreamm() {
    console.log("DB_WORKER Listening for matched trades on 'trades:queue'...");

    let lastId = '$';

    while(true) {
        try {
            const stream = await redisClient.xread('BLOCK',0, 'STREAMS' , 'trades;queue', lastId);

            if(stream) {
                const messages = stream[0][1];

                for(const message of messages) {
                    lastId = message[0];
                    const filedValues = message[1];
                    const tradeDataIndex = filedValues.indexOf('tradeData');

                    if(tradeDataIndex !== -1) {
                        const rawTrade = filedValues[tradeDataIndex+1];
                        const tradePayLoad = JSON.parse(rawTrade);

                        await persistTradeToDB(tradePayLoad);
                    }
                }
            }catch (error) {
                console.error("DB-WORKER redis stream error:", error);
                await new Promise (res => setTimeout(res,1000));
            }
        }
    }

    async function persistTradeToDB(trade:any) {
        const client = await dbPool.connect();
        try {
            await client.query('BEGIN');

            //update order status to filled (assuming full fills)
            await client.query(
                `UPDATE orders SET status = 'FILLED' , filled_qty + $1 WHERE id IN ($2 , $3)`,
                [trade.qty , trade.bidOrderId , trade.askOrderId]
            );

            // we will write the complex balance transfer logic here next 
            //(Unlocking funds, swapping the base and quote assets between buyer and seller)

            await client.query('COMMIT');
            console.log(`[DB-WORKER] Trade settled in Postres : ${trade.qty} @ $${trade.price}`);
        }catch(error) {
            await client.query('ROLLBACK');
            console.error("[DB_WORKER failed to settle trade:", error);
        }finally {
            client.release();
        }
    }
}

processTradeStreamm();