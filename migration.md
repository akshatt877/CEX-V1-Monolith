Architecture Migration Log: V1 Monolith to V2 Distributed
Phase 2: Decoupling the Matching Engine (Days 21–22)
1. The Bottleneck (V1 Monolithic Architecture)
In our V1 build, the POST /api/orders route operated synchronously.

The Flow: The Express API received a request, ran multiple un-locked SELECT queries to check user balances, inserted a pending order, and immediately invoked engine.matchOrders() in the same process.

The Problem:

Event Loop Blocking: If the matching engine took 20ms to traverse the orderbook arrays, the Node.js main thread was blocked, meaning no other users could place orders during that time.

Race Conditions: Because we used standard SELECT statements, two concurrent requests from the same user could read the same balance simultaneously, bypassing validation and causing a "double-spend" of their funds.

2. The Solution (V2 Event-Driven Architecture)
We decoupled the HTTP API from the Matching Engine by introducing Redis Streams as an event bus and implementing strict Postgres Row-Level Locking.

A. Database Transaction Redesign (SELECT ... FOR UPDATE)
We removed the vulnerable SELECT queries and replaced them with a strict, atomic database transaction (BEGIN -> COMMIT).

We implemented a pessimistic lock using SELECT ... FOR UPDATE on the balances table.

This ensures that if a user rapid-fires the "Buy" button, Postgres queues the transactions and processes them sequentially, mathematically eliminating double-spend vulnerabilities.

We only lock the specific asset being spent (Fiat for BUY orders, the underlying Stock for SELL orders).

B. Redis Stream Ingestion (orders:queue)
The Express API no longer knows the OrderbookEngine exists.

Once the database transaction safely commits and locks the user's funds, the API pushes an orderPayload to a Redis Stream (orders:queue) using the xadd command.

The API then immediately returns a 201 Accepted to the client.

The Result: API latency dropped significantly. Express now operates purely as a stateless, high-throughput gateway, offloading all heavy computation to the background.

3. Engineering Trade-offs
Pros: Massive increase in API throughput (Requests Per Second). Zero risk of double-spending. The matching engine can now be scaled or restarted independently of the API gateway.

Cons: We introduced Eventual Consistency. The user receives a 201 Accepted before the trade is actually matched. This requires us to build a WebSocket layer later to notify the UI when the asynchronous matching completes.





