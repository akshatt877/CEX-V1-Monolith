import {redisClient} from '../config/redis.js';
import {dbPool}  from '../config/db.js';

interface TradePayLoad {
    buyerId: string | number;
    sellerId: string | number;
    stockId: number;
    price: number;
    qty: number;
    bidOrderId: number;
    askOrderId: number;
}


async function processTradeStream() {
    console.log("DB_WORKER Listening for matched trades on 'trades:queue'...");

    let lastId = '$';

    while(true) {
        try {
            const stream = await redisClient.xread('BLOCK', 0, 'STREAMS', 'trades:queue', lastId);

            const firstStream = stream?.[0];
            if (firstStream?.[1]) {
                const messages = firstStream[1];

                for(const message of messages) {
                    lastId = message[0];
                    const filedValues = message[1];
                    const tradeDataIndex = filedValues.indexOf('tradeData');

                    if(tradeDataIndex !== -1) {
                        const rawTrade = filedValues[tradeDataIndex+1];
                        if (typeof rawTrade !== 'string') {
                            continue;
                        }
                        const tradePayLoad = JSON.parse(rawTrade);

                        await persistTradeToDB(tradePayLoad);
                    }
                }
            }

        
        }
        catch (error) {
                console.error("DB-WORKER redis stream error:", error);
                await new Promise (res => setTimeout(res,1000));
            }
    }

    async function persistTradeToDB(trade:any) {
        const client = await dbPool.connect();
        try {
            await client.query('BEGIN');
  
          const {buyerId, sellerId, stockId , price , qty , buyerOrderId , sellerOrderId } = trade;
            const totalTradeValue = Number(price) * Number(qty);
            const quoteAssetId = 8;

            if(!buyerOrderId || !sellerOrderId) {
                console.error("Missing order ID's engine sent:" , trade);
                throw new Error("Missing buyerOrderId or sellerOrderId in  payload");
            }

            const stockResult = await client.query(`SELECT symbol FROM stocks WHERE id = $1`,[stockId]);
            const symbol = stockResult.rows[0]?.symbol;

            if(!symbol) throw new Error(`Stock Id ${stockId} not found in stocks table`);

            await client.query(
                ` INSERT INTO trades (buyer_id, seller_id , symbol , quantity,buyer_order_id,seller_order_id, price)
                VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                [buyerId, sellerId , symbol , qty , buyerOrderId , sellerOrderId, price]
            );
            
            //inseting into fills
            await client.query(
                `INSERT INTO fills (stock_id , price , qty, buy_order_id , sell_order_id)
                VALUES ($1, $2 , $3 , $4 , $5)`,
                [stockId , price, qty , buyerOrderId , sellerOrderId]
            );
            
            //update orders status 
            await client.query(
                `UPDATE orders
                SET filled_qty = filled_qty + $1,
                   status = CASE
                   WHEN filled_qty + $1 >= qty THEN 'FILLED'
                   ELSE 'PARTIALLY_FILLED'
                   END
                WHERE id IN ($2, $3)`,
                [qty , buyerOrderId , sellerOrderId]
            );


            //SETTLE THE BUYER -> Buyer spends locked currency(decrease total and locked)

            await client.query(
                `UPDATE balances
                 SET total_amount = total_amount - $1,
                     locked_amount = locked_amount - $1
                 WHERE user_id = $2 AND asset_id = $3`,
                [totalTradeValue , buyerId , quoteAssetId]
            );

            //buyer receives the STOCK- handling first time buying
            await client.query(
                `INSERT INTO balances (user_id, asset_id, total_amount, locked_amount)
                 VALUES ($1, $2, $3, 0)
                ON CONFLICT (user_id , asset_id)
                DO UPDATE SET total_amount = balances.total_amount + EXCLUDED.total_amount`,
                [buyerId , stockId , qty]
            );


            // Seller delivers the stock
            await client.query(
                `UPDATE balances
                 SET total_amount = total_amount - $1,
                     locked_amount = locked_amount - $1
                 WHERE user_id = $2 AND asset_id = $3`,
                [qty, sellerId, stockId]
            );
            
            //Seller receives quote currency
            await client.query(
                `INSERT INTO balances (user_id, asset_id, total_amount, locked_amount)
                 VALUES ($1, $2, $3, 0)
                 ON CONFLICT (user_id, asset_id)
                 DO UPDATE SET total_amount = balances.total_amount + EXCLUDED.total_amount`,
                [sellerId, quoteAssetId, totalTradeValue]
            );


            // we will write the complex balance transfer logic here next 
            //(Unlocking funds, swapping the base and quote assets between buyer and seller)

            await client.query('COMMIT');
            console.log(`[DB-WORKER] Trade settled in Postgres : ${trade.qty} @ $${trade.price}`);

            //Broadcast to WebSocket Clients regarding the Trade settled above this 

            await redisClient.publish(
                'trade-updates',
                JSON.stringify({
                    type:'TRADE_EXECUTED',
                    data: {
                        price: price,
                        qty: qty,
                        stockId: stockId,
                        buyerId: buyerId,
                        sellerId: sellerId,
                        timeStamp: Date.now()
                    }
                })
            )
        }catch(error) {
            await client.query("ROLLBACK")
            console.error("[DB_WORKER] failed to settle trade:", error);
        }finally {
            client.release();
        }
    }
}

processTradeStream();