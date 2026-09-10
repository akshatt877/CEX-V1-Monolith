import { Router, type Request, type Response } from "express";
import { dbPool } from "../config/db.js";
//import { engine, type Order } from "../engine/orderbook.js"; -> done so that the orders goes via redis connection 
import {redisClient} from '../config/redis.js';
import crypto from "crypto";
import { parse } from "path";
import type { promises } from "dns";

const router = Router();

//POST /api/orders
router.post("/", async (req: Request, res: Response): Promise<void> => {
  const { userId, stockId, price, qty, side, type } = req.body;

  if (!userId || !stockId || !price || !qty || !side || !type) {
    res.status(400).json({
      error: "Missing required order placement fields.",
    });
    return;
  }

  const client = await dbPool.connect(); //connection from the DB
  let dbOrderId : string;

  try {
    await client.query('BEGIN');
    let assetIdToLock: number;
    let amountToLock: number;

    if(side == 'BUY'){
      assetIdToLock = 8; // We must lock your Cash balance so you can pay for the stock.
      amountToLock = Number(price) * Number(qty);
    }else {
      assetIdToLock = stockId;
      amountToLock = Number(qty);
    }

    const balanceQuery = `
    SELECT total_amount , locked_amount 
    FROM balances
    WHERE user_id = $1 AND asset_id = $2
    FOR UPDATE
    `;

    const balanceRes = await client.query(balanceQuery, [userId , assetIdToLock]);

    if(balanceRes.rows.length === 0){
      throw new Error('Balance record not found for this asset ');
    }

    const {total_amount , locked_amount} = balanceRes.rows[0];
    const availableAmount = parseFloat(total_amount) - parseFloat(locked_amount);

    if(availableAmount < amountToLock){
      throw new Error("Insufficient funds available ");
    }

    const lockQuery = `
    UPDATE balances
    SET locked_amount = locked_amount + $1
    WHERE user_id = $2 AND asset_id = $3
    `;

    await client.query(lockQuery , [amountToLock , userId , assetIdToLock]);

    const insertOrderQuery =`
    INSERT INTO orders(user_id,stock_id , side, type , price , qty , status)
    VALUES ($1, $2, $3, $4, $5, $6, 'PENDING')
    RETURNING id
    `;

    const orderRes = await client.query(insertOrderQuery , [userId , stockId , side, type, price, qty]);
    dbOrderId = orderRes.rows[0].id.toString();

    await client.query('COMMIT');
  }catch(dbError: any){
    await client.query('ROLLBACK');
    console.error("DB Transaction failed" , dbError.message);
    res.status(400).json({
      error: dbError.message || "Failed to process order"
    });
    return ;
  }finally {
    client.release();
  }

  //Pushing to redis Stream (Only runs if the DB commit succeeds)
try {
  const orderPayload = {
     id: dbOrderId.toString(),
            userId: userId.toString(),
            stockId: stockId.toString(),
            price: Number(price),
            qty: Number(qty),
            filled: 0,
            side: side,
            type: type
  };
   
  //pushing to orders:queue stream 
  await redisClient.xadd (
    'orders:queue',
    '*',
    'orderData',
    JSON.stringify(orderPayload)
  );

  res.status(201).json({
    message: "Order placed successfully . Waiting for execution",
    orderId: dbOrderId
  });
}catch(redisError){
  console.error("REDIS PUSH FAILED" , redisError);
  res.status(500).json({
    error: "Order saved but failed to queue for execution "
  })
}
});



router.get("/open", async (req:Request , res: Response): Promise<void> => {
  const userId = req.query.userId as string;

  if(!userId){
    res.status(400).json({
      error:"userId query parameter is missing"
    });
    return;
  }

  const client = await dbPool.connect();
  try{
    await client.query("BEGIN"); //to handle rollbacks 

    const openordersQuery = `SELECT * FROM orders
     WHERE user_id=$1 
        AND status IN ('PENDING','PARTIALLY_FILLED')
    ORDER BY id DESC;
    `;

    const openOrdersResult = await client.query(openordersQuery,[userId]);

    res.status(200).json({
      success: true,
      orders: openOrdersResult.rows
    });
  }catch(error){
    console.error("Error fetching open orders:",error);
    res.status(500).json({
      error: "Server error fetching open orders"
    });
  }finally {
    client.release();
  }
});

//Fetch past order
router.get('/history', async (req:Request , res:Response): Promise<void> => {
   const userId = req.query.userId as string;

   if(!userId){
    res.status(400).json({
      error:"userId query parameter is required"
    });
    return;
   }

   const client = await dbPool.connect();
   try {
       await client.query("BEGIN");

       const historyQuery = `
       SELECT *
       FROM orders
       WHERE user_id = $1
         AND status IN ('FILLED' , 'CANCELLED' ,'PARTIALLY_FILLED')
       ORDER BY id DESC
       LIMIT 100;
      `;

      const historyResult = await client.query(historyQuery , [userId]);

      res.status(200).json({
        success: true,
        orders: historyResult.rows
      });
   }catch(error) {
    console.error("Error fetching order history:" , error);
    res.status(500).json({
      error:"Server error fetching history"
    });
   }finally {
    client.release();
   }
})

router.delete("/:id", async (req: Request, res: Response): Promise<void> => {
  const { id: orderId } = req.params;

  if (!orderId || typeof orderId !== "string") {
    res.status(400).json({ error: "Invalid Order ID format" });
    return;
  }

  try {
    const cancelPayload = {
      action: "CANCEL",
      orderId: orderId.toString(),
    };

    await redisClient.xadd(
      "orders:queue",
      "*",
      "cancelData",
      JSON.stringify(cancelPayload)
    );

    res.status(200).json({
      message: "Cancel request queued successfully",
    });
  } catch (error) {
    console.error("REDIS PUSH FAILED for CANCEL", error);
    res.status(500).json({
      error: "Failed to queue cancel request",
    });
  }
});


export default router;













/**
 * Because bids and asks arrays are strictly sorted by price-time priority, replacing the array using .filter() can sometimes trigger memory garbage-collection spikes or break the exact sorting reference. Using .findIndex() combined with .splice(index, 1) surgically removes the exact node while leaving the rest of the array completely untouched and perfectly sorted!
 * 
 */