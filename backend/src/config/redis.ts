// this file ensures that entire app shares one pipe to redis so that for every new request new connection need not to be setup 

import {Redis} from 'ioredis';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({path: path.resolve(__dirname , '../../../.env')});

//for default redis port
const redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6379';

export const  redisClient = new Redis(redisUrl, {
    maxRetriesPerRequest : null,
    family: 4,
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