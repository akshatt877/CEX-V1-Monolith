import { Router, type Request, type Response } from 'express';
import { dbPool } from '../config/db.js';
import {
  getAuthenticatedUserId,
  requireAuth,
} from '../middleware/auth.js';

const router = Router();

router.get('/', requireAuth, async (_req: Request, res: Response): Promise<void> => {
  try {
    const userId = getAuthenticatedUserId(res);
    const result = await dbPool.query(
      `SELECT
         s.id AS "assetId",
         s.symbol,
         s.title AS name,
         b.total_amount AS "totalAmount",
         b.locked_amount AS "lockedAmount",
         b.total_amount - b.locked_amount AS available
       FROM balances b
       JOIN stocks s ON s.id = b.asset_id
       WHERE b.user_id = $1
       ORDER BY s.symbol`,
      [userId],
    );

    res.status(200).json({ success: true, balances: result.rows });
  } catch (error) {
    console.error('Error fetching authenticated user balances:', error);
    res.status(500).json({ error: 'Unable to fetch balances' });
  }
});

export default router;
