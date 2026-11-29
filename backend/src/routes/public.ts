import { Router, type Request, type Response } from 'express';
import { dbPool } from '../config/db.js';
import { engine } from '../engine/orderbook.js';

const router = Router();

// GET: Public Orderbook Depth
router.get('/orderbook/:symbol', async (req: Request, res: Response) => {
    const { symbol } = req.params;

    if (!symbol) {
        res.status(400).json({
            error: "Missing Symbol field is required",
        });
        return;
    }

    const client = await dbPool.connect();
    try {
        const stockRes = await client.query('SELECT id FROM stocks WHERE symbol = $1', [String(symbol).toUpperCase()]);
        const stockId = stockRes.rows[0]?.id;

        let rawBids: any[] = [];
        let rawAsks: any[] = [];

        if (stockId) {
            const ordersRes = await client.query(`
                SELECT side, price, qty, filled_qty
                FROM orders
                WHERE stock_id = $1 AND status IN ('PENDING', 'PARTIALLY_FILLED')
            `, [stockId]);

            for (const order of ordersRes.rows) {
                const item = {
                    price: Number(order.price),
                    qty: Number(order.qty),
                    filled: Number(order.filled_qty)
                };
                if (order.side === 'BUY') rawBids.push(item);
                else rawAsks.push(item);
            }
        }

        // Helper function to group orders by price and sum of the remaining quantities
        const aggregateOrders = (orders: any[]) => {
            const depthMap: Record<number, number> = {};

            for (const order of orders) {
                const remainingQty = order.qty - order.filled;
                if (remainingQty > 0) {
                    if (depthMap[order.price] === undefined) {
                        depthMap[order.price] = 0;
                    }
                    depthMap[order.price]! += remainingQty;
                }
            }

            // Converting the map back into an array of objects
            return Object.entries(depthMap).map(([price, totalQty]) => ({
                price: parseFloat(price),
                totalQty: totalQty,
            }));
        };

        // Bids sorted highest price first
        const aggregateBids = aggregateOrders(rawBids).sort((a, b) => b.price - a.price);
        // Asks sorted lowest price first
        const aggregateAsks = aggregateOrders(rawAsks).sort((a, b) => a.price - b.price);

        return res.status(200).json({
            symbol,
            bids: aggregateBids,
            asks: aggregateAsks
        });
    } catch (error) {
        console.error("Error fetching orderbook depth:", error);
        return res.status(500).json({ error: "Failed to fetch orderbook depth" });
    } finally {
        client.release();
    }
});

// GET: Public Trade history
router.get('/trades/:symbol', async (req: Request, res: Response) => {
    const { symbol } = req.params;

    if (!symbol) {
        res.status(400).json({
            error: "Missing Symbol field is required",
        });
        return;
    }

    const client = await dbPool.connect();
    try {
        await client.query("BEGIN");

        const tradeQuery = `SELECT price, quantity, executed_at
        FROM trades
        WHERE symbol = $1
        ORDER BY executed_at DESC
        LIMIT 50;
        `;

        const tradesResult = await client.query(tradeQuery, [String(symbol).toUpperCase()]);

        return res.status(200).json({
            success: true,
            trades: tradesResult.rows
        });
    } catch (error) {
        console.error("Error fetching trades:", error);
        return res.status(500).json({
            error: "Server error fetching trades"
        });
    } finally {
        client.release();
    }
});

// GET: Public Users List
router.get('/users', async (req: Request, res: Response) => {
    const client = await dbPool.connect();
    try {
        const result = await client.query('SELECT id, username FROM users ORDER BY id ASC;');
        return res.status(200).json({
            success: true,
            users: result.rows
        });
    } catch (error) {
        console.error("Error fetching users:", error);
        return res.status(500).json({ error: "Server error fetching users" });
    } finally {
        client.release();
    }
});

export default router;