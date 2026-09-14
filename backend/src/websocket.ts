import { WebSocketServer, WebSocket } from 'ws';
import http from 'http';
import { redisClient } from './config/redis.js';

export function setupWebSocket(server: http.Server){
    const wss =  new WebSocketServer({server});

    wss.on('connection' , (ws:WebSocket) => {
        console.log('WS Client connected to the liver ticker feed');

        ws.send(JSON.stringify({
            type:'WELCOME' , message: 'Connected to Exchange Live Feed'
        }));

        ws.on('close' ,() => {
            console.log('WS Client disconnected.');
        });
    });

    //subscribe to redis to broaddcast trades to all connected clients
    const subscriber = redisClient.duplicate();
    subscriber.subscribe ('trade-updates' , (err) => {
        if(err) console.error('WS Failed to subscribe to Redis channel:' , err);
    });


    subscriber.on('message',(channel, message) => {
        if(channel === 'trade-updates') {
            //broadcasting live trade to every active user on frontend 
            wss.clients.forEach((client) => {
                if(client.readyState === WebSocket.OPEN) {
                    client.send(message);
                }
            });
        }
    });

    console.log('WebSocket Gateway is active.');
}