import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

import  express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import authRoutes from './routes/auth.js';
import balanceRoutes from './routes/balance.js';
import orderRoutes from './routes/order.js'
import publicRoutes from './routes/public.js'
import helpRoutes from './routes/help.js';
import { setupWebSocket } from './websocket.js';
import http from 'http';

//Resolving environment vaiables from project root
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({path : path.resolve(__dirname,'../../.env')});


const app = express();
const configuredPort = Number(process.env.PORT ?? "3000");
if (!Number.isInteger(configuredPort) || configuredPort < 1 || configuredPort > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
}
const portCandidates = [...new Set([
    configuredPort,
    ...Array.from({ length: 11 }, (_, index) => 3000 + index),
])];

const frontendOrigins = (process.env.FRONTEND_ORIGINS ?? 'http://localhost:3001')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

app.use(cors({ origin: frontendOrigins, credentials: true }));
app.use(cookieParser());
app.use(express.json()); //parses incoming JSON payload

// Mount application routes
app.use('/api/auth', authRoutes);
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

//wrap express in a native Node HTTP Server
const server = http.createServer(app);

//Attaching websocket listeners
setupWebSocket(server);

function listenOnPort(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
        const onError = (error: NodeJS.ErrnoException) => {
            server.off('listening', onListening);
            reject(error);
        };
        const onListening = () => {
            server.off('error', onError);
            resolve();
        };

        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port);
    });
}

function isPortInUse(error: unknown): boolean {
    return (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'EADDRINUSE'
    );
}

async function startServer(): Promise<void> {
    for (const port of portCandidates) {
        try {
            await listenOnPort(port);
            console.log(`[HTTP] Gateway listening on http://localhost:${port}`);
            console.log(`[WS] WebSocket server active on ws://localhost:${port}`);
            return;
        } catch (error) {
            if (!isPortInUse(error)) throw error;
            console.warn(`[HTTP] Port ${port} is already in use; trying another port.`);
        }
    }

    throw new Error(
        `No API port is available in ${portCandidates.join(', ')}.`,
    );
}

void startServer().catch((error: unknown) => {
    console.error('[HTTP] Gateway failed to start:', error);
    process.exit(1);
});