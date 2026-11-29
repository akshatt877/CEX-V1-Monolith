import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

import  express from 'express';
import cors from 'cors';
import balanceRoutes from './routes/balance.js';
import orderRoutes from './routes/order.js'
import publicRoutes from './routes/public.js'
import helpRoutes from './routes/help.js';
import { dbPool } from './config/db.js';
import { redisClient } from './config/redis.js';
import { engine } from './engine/orderbook.js';
import { setupWebSocket } from './websocket.js';
import http from 'http';

//Resolving environment vaiables from project root
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({path : path.resolve(__dirname,'../../.env')});


const app = express();
const PORT = process.env.PORT || 3001;

// Allow requests from both the Next.js dev server and production build
app.use(cors({
  origin: ['http://localhost:3000', 'http://localhost:3001', 'http://127.0.0.1:3001'],
  methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type'],
}));
app.use(express.json()); //parses incoming JSON payload

// Mount application routes
app.use('/api/balances',balanceRoutes);
app.use('/api/orders',orderRoutes);
app.use('/api/public',publicRoutes)
app.use('/api/help', helpRoutes);

//Health check route
app.get('/health',(req,res)  => {
    res.status(200).json({
        status: "healthy",timestamp:new Date()
    });
})

//written in stage6 of application building where moving to in-memory db from cloud Db to fetch balance from db when server starts first time that's why syncing DB with our orderEngine

async function syncEngineCache() {
    console.log("Pre-loading engine memory from cloud ledger.");
    const client = await dbPool.connect();
    try {
     

        const queryText = `
        SELECT b.user_id, s.symbol, b.total_amount, b.locked_amount
        FROM balances b
        JOIN stocks s ON b.asset_id = s.id;
        `;

        const result = await client.query(queryText);

        for(const row of result.rows){
            const {user_id,symbol,total_amount,locked_amount} = row;

            //now initalize the in memory with the data received from DB
            engine.initializeUserSpace(user_id.toString(),symbol);
            //Useing  the ! operator to guarantee to TypeScript that the user space  exists and finding symbol for userId will not cause crash of server
            engine.balances[user_id.toString()]![symbol] = {
                available: parseFloat(total_amount)-parseFloat(locked_amount),
                locked: parseFloat(locked_amount),
            };
        }

        console.log("In-memory db is populated now")
    }catch(error) {
        console.error("Failed to populate in-memory db engine",error);
        process.exit(1);
    }finally{
        client.release();
    }
}

app.get('/debug/engine', (req, res) => {
    // This directly exposes the objects we just built using the OrderBook Engine!
    res.status(200).json({
        bids: engine.bids,
        asks: engine.asks,
        balancesCache: engine.balances
    });
});

//wrap express in a native Node HTTP Server
const server = http.createServer(app);

//Attaching websocket listeners
setupWebSocket(server);

server.listen(PORT, async () => {
    console.log(`[HTTP] Gateway listening on http://localhost:${PORT}`);
    console.log(`[WS] WebSocket server active on ws://localhost:${PORT}`);
    await syncEngineCache();
});

/* 🔍 TEMPORARY  ROUTE
app.get('/debug/users', async (req, res) => {
    try {
        const { dbPool } = await import('./config/db.js');
        const client = await dbPool.connect();
        
        const queryText = `
        SELECT id,username
        FROM users;
        `; 

        const result = await client.query(queryText);
        client.release();
        
        res.status(200).json(result.rows);
    } catch (error) {
        res.status(500).json({ error: "Debug route failed", details: error });
    }
});
*/


/*  This was used when we dont have the balance.ts file with the definition of route so at that time we were using core logic to fetch the data now we have defind the route object and defined route in here also so we are removing this  
import {dbPool} from './config/db.js';
import { title } from 'process';

async function verifyInfra(){
    console.log("Starting NexisCEX Core Engine Validation..");
     const client = await dbPool.connect();

     try {
        console.log("Connection pool handshake initiated. Fetching ledger state");

        //Query our seeded user and stock tables using JOIN relational mapping

        const testQuery = `
          SELECT 
            u.username,
            s.symbol,
            b.total_amount,
            b.locked_amount
          FROM balances b
          JOIN users u ON b.user_id = u.id
          JOIN stocks s ON b.asset_id = s.id
          ORDER BY u.username ASC;
        `;

        const result  = await client.query(testQuery);

        console.log("Live Ledger Data Screenshot");
        console.table(result.rows);
        console.log("----------");

        console.log("Infra Validation : Pass");
    }catch(error) {
        console.error("Infra Validation Failed");
        console.error(error);
        process.exit(1);
    }finally{
        client.release();
        console.log("Client safely returned to pool");
        await dbPool.end();
        console.log("Connection pool drained . Process exits cleanly.");
    }
}

verifyInfra();

*/