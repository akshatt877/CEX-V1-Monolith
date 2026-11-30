import { WebSocketServer, WebSocket } from 'ws';
import http from 'http';
import { redisClient } from './config/redis.js';

export function setupWebSocket(server: http.Server){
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
    void subscriber.subscribe('trade-updates', 'orderbook-updates');
    subscriber.on('error', (error) => {
        console.error('WS Redis subscription error:', error);
    });

    subscriber.on('message', (_channel, message) => {
        wss.clients.forEach((client) => {
            if(client.readyState === WebSocket.OPEN) {
                client.send(message);
            }
        });
    });

    console.log('WebSocket Gateway is active.');
}