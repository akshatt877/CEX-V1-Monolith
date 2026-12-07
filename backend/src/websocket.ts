import { WebSocketServer, WebSocket } from 'ws';
import http from 'http';
import { redisClient } from './config/redis.js';

export function setupWebSocket(server: http.Server): () => Promise<void> {
    const wss =  new WebSocketServer({server});

    wss.on('error', (error) => {
        console.error('[WS] Gateway error:', error);
    });

    wss.on('connection' , (ws:WebSocket) => {
        console.log('WS Client connected to the liver ticker feed');

        ws.send(JSON.stringify({
            type:'WELCOME' , message: 'Connected to Exchange Live Feed'
        }));

        ws.on('close' ,() => {
            console.log('WS Client disconnected.');
        });
    });

    const subscriber = redisClient.duplicate();
    subscriber.on('error', (error) => {
        console.error('WS Redis subscription error:', error);
    });
    void subscriber.subscribe('trade-updates', 'orderbook-updates').catch((error) => {
        console.error('WS Failed to subscribe to Redis channels:', error);
    });

    subscriber.on('message', (_channel, message) => {
        wss.clients.forEach((client) => {
            if(client.readyState === WebSocket.OPEN) {
                client.send(message);
            }
        });
    });

    console.log('WebSocket Gateway is active.');

    return async () => {
        for (const client of wss.clients) {
            client.terminate();
        }
        await new Promise<void>((resolve) => {
            wss.close(() => resolve());
        });
        try {
            await subscriber.quit();
        } catch {
            subscriber.disconnect();
        }
    };
}