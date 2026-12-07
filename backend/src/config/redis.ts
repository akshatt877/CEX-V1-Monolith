// this file ensures that entire app shares one pipe to redis so that for every new request new connection need not to be setup 

import {Redis} from 'ioredis';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({path: path.resolve(__dirname , '../../../.env')});

//for default redis port in development; require REDIS_URL explicitly in production
const configuredRedisUrl = process.env.REDIS_URL?.trim();
if (!configuredRedisUrl && process.env.NODE_ENV === 'production') {
    console.error('CRITICAL ERROR : REDIS_URL environment variable is missing in production');
    process.exit(1);
}
const redisUrl = configuredRedisUrl || 'redis://127.0.0.1:6379';
const useTls = redisUrl.startsWith('rediss://');

export const  redisClient = new Redis(redisUrl, {
    maxRetriesPerRequest : null,
    enableReadyCheck: true,
    ...(useTls
        ? {
            tls: {
                rejectUnauthorized: process.env.REDIS_TLS_REJECT_UNAUTHORIZED !== 'false',
            },
        }
        : {}),
    retryStrategy(times: number){
        // to connect again if redis crashes
        return Math.min(times * 50 , 2000);
    }
});

redisClient.on('connect' , ()=> {
    console.log('Redis Connected Successfully');
});

redisClient.on('error' , (err:any) => {
    console.error('Redis Connection Error:' , err);
})