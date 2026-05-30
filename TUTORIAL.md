# Signed Webhooks: A Complete Implementation Guide

## What's a Webhook and Why Should You Care

The traditional way to know when something happens in another system is to keep asking. Every few seconds, you poll an API:

```
"Anything new?"
"No."
"Anything new?"
"No."
"Anything new?"
"Yes - here's the data."
```

This works, but the downside is that most network requests and server resources are wasted because the client keeps checking for updates even when there's no new data.

A webhook flips the model around — the other system calls you when something happens, instead of you constantly asking.

Still sounds confusing? Let's take a simple example.

Imagine you buy something from an e-commerce website and complete the payment using a payment gateway like Stripe or Razorpay. Now the website wants to know whether the payment was successful so it can confirm your order. Instead of repeatedly checking the payment status, the payment gateway instantly sends a notification to the website once the payment succeeds.

That notification is essentially a webhook.

In this project, whenever a new order is created, the sender application immediately sends a webhook request to the receiver application with the order details.

---

## Why We Sign Them

A `/webhook` endpoint is usually public meaning anyone on the internet can technically send a POST request to it. Without verification, the receiver has no way to know whether the request actually came from the real sender and would blindly accept everything — fake orders, modified payloads, or requests from completely unknown sources.

So how does the receiver know whether a webhook is actually genuine?

That's where signing comes in.

To solve this, both sender and receiver share a secret key. This key never travels over the network — both applications already have it configured.

Whenever the sender fires a webhook, it uses the payload, timestamp, and secret key to generate a unique signature and sends it in the request headers.

On the other end, the receiver generates the same signature using the same three inputs and compares them. If they match the request is genuine. If they don't, it gets rejected.

The timestamp adds another layer of protection. Without it, someone could intercept a valid signed request and resend it later — same signature, receiver accepts it again. Including the timestamp in what gets signed lets the receiver reject anything older than 5 minutes.

---

## Project Structure

```

.
├── src/
│   ├── sender/index.ts      — Starts the server, creates orders, fires the webhook
│   ├── receiver/index.ts    — Receives the webhook, verifies the signature, logs the payload
│   ├── shared/retry.ts      — Handles retry logic with exponential backoff
│   ├── models/Order.ts      — Defines the order schema
│   └── db/connect.ts        — Connects to MongoDB
├── .env.example             — Template for environment variables
└── TUTORIAL.md              — This file

```

---

## The Sender

When a POST request hits `/orders`, the application first stores the order in the database, then generates a signed payload, and finally sends the webhook to the receiver.

### Creating the Order

```ts
const order = await Order.create({ amount, status });
```

This saves the order to MongoDB and waits for it to complete before moving on. We need the generated `_id` and `created_at` to include in the webhook payload.

### Signing the Payload

```ts
const rawBody = JSON.stringify(payload);
const timestamp = Math.floor(Date.now() / 1000);

const signature = crypto
  .createHmac("sha256", secret)
  .update(`${timestamp}.${rawBody}`)
  .digest("hex");
```

We serialize the payload only once and reuse that exact string for both signing and sending the request. We don't generate it twice, because even small differences in `JSON.stringify` output — like whitespace or number formatting — can change the signature and cause verification to fail even when nothing is actually wrong.

`Math.floor(Date.now() / 1000)` gives the current time in seconds as a Unix timestamp. We include this in the signature so the receiver can check whether the request is still fresh and not an old replay.

`crypto.createHmac("sha256", secret)` generates a fixed signature using both the secret key and the message (`timestamp.rawBody`). The same inputs will always produce the same result, but without the secret key it cannot be recreated.

### Firing the Webhook

```ts
retryWithBackoff(() =>
  axios.post(webhookUrl, rawBody, {
    headers: {
      "Content-Type": "application/json",
      "X-Webhook-Timestamp": timestamp.toString(),
      "X-Webhook-Signature": signature,
    },
  }),
).catch((err) => {
  console.error("Webhook delivery failed after all retries:", err.message);
});

return res.status(201).json(order);
```

Each webhook request sends two important headers:

- `X-Webhook-Timestamp` — when the request was sent (Unix time)
- `X-Webhook-Signature` — signature used by the receiver to verify authenticity

There is no `await` before `retryWithBackoff`, and that's intentional. The webhook is sent in the background while the API immediately responds with `201`.

If we waited for retries to finish, the client would be blocked for seconds. Keeping it async keeps order creation fast and decoupled from delivery.

---

## The Receiver

Before the receiver does anything with an incoming webhook, it needs to verify it's actually legitimate.

### Why `express.raw()` and Not `express.json()`

```ts
app.use(express.raw({ type: "application/json" }));
```

`express.json()` parses the body and discards the original string. When you try to re-serialize it with `JSON.stringify`, you don't always get the same bytes back — a whitespace difference here, a number formatting edge case there. The signature fails on a request that was never tampered with, and you'll spend hours wondering why.

`express.raw()` gives you the exact bytes that arrived in the request. We verify against those. No guessing.

### Verification

Every incoming request goes through a series of checks before we trust it.

```ts
if (!signature || !timestamp) {
  return res.status(400).json({ message: "Missing required headers" });
}
```

**400** — The request is missing headers we can't work without. Nothing to verify, reject immediately.

```ts
if (Math.abs(now - ts) > 300) {
  return res.status(408).json({ message: "Webhook timestamp is too old" });
}
```

**408** — The timestamp is more than 5 minutes old. We don't care if the signature is valid — a stale request gets rejected.

```ts
if (!crypto.timingSafeEqual(sigBuffer, expectedBuffer)) {
  return res.status(401).json({ message: "Invalid signature" });
}
```

**401** — The signature doesn't match. Either someone tampered with the payload or the request didn't come from who we think it did. We return 401 and not 400 because the request itself is fine — it just isn't authorized to be here.

```ts
payload = JSON.parse(rawBody.toString());
```

**422** — The signature passed but the body isn't valid JSON. Something is off with the payload itself.

### Why `timingSafeEqual` and Not `===`

Regular string comparison stops the moment it finds the first difference. An attacker can measure how long the comparison takes and use that to guess the correct signature one character at a time — faster comparison means earlier mismatch.

`timingSafeEqual` always takes exactly the same amount of time no matter where the mismatch is. Nothing leaked.

### Logging the Payload

```ts
console.log("✅ Verified webhook payload:", JSON.stringify(payload, null, 2));
```

This line only runs after every check passes. You never log a payload you haven't verified yet — that would make the whole verification pointless.

---

## The Retry System

Webhook delivery isn't always guaranteed. The receiver could be temporarily down, restarting, or just slow. Instead of firing once and hoping for the best, the sender retries up to 3 times before giving up.

```ts
for (let attempt = 0; attempt <= maxRetries; attempt++) {
  try {
    const result = await fn();
    if (attempt === 0) {
      console.log(`✅ Webhook delivered successfully on first attempt`);
    } else {
      console.log(`✅ Webhook delivered successfully on retry ${attempt}`);
    }
    return result;
  } catch (err) {
    lastError = err;
    if (attempt < maxRetries) {
      console.log(
        `Webhook ${attempt === 0 ? "initial attempt" : `retry ${attempt}`} failed. Retrying in ${delays[attempt]}ms...`,
      );
      await delay(delays[attempt]);
    }
  }
}
```

The loop runs from 0 to 3 — four total attempts. Attempt 0 is the first try, attempts 1 to 3 are the retries. If any attempt succeeds it returns immediately. If all four fail, the last error gets thrown.

We don't retry immediately — hitting a down server straight away almost always fails again. Instead we wait a little longer each time: 1 second, then 3, then 9. Each delay is three times the previous one, giving the receiver a 13 second window to recover.

The logs tell you exactly what's happening at each stage. The first attempt logs as "initial attempt failed", retries log as "retry 1 failed", "retry 2 failed", and a successful delivery tells you whether it was the first attempt or which retry finally got through.

---

## Running It Locally

### Prerequisites

- Node.js
- A MongoDB Atlas account — free tier works fine

### Setup

```bash
git clone <your-repo-url>
cd webhook-assignment
npm install
cp .env.example .env
```

Now open `.env` and fill in your details:

```
MONGO_URI=your_mongodb_connection_string
PORT=3000
RECEIVER_PORT=4000
WEBHOOK_URL=http://localhost:4000/webhook
WEBHOOK_SECRET=any_strong_random_string
```

### Start the Servers

Start the receiver first — if the sender comes up first and a request comes in before the receiver is ready, the first delivery attempt will fail straight away.

Terminal 1:

```bash
npm run dev:receiver
```

Terminal 2:

```bash
npm run dev:sender
```

### Create an Order

```bash
curl -X POST http://localhost:3000/orders \
  -H "Content-Type: application/json" \
  -d '{"amount": 100, "status": "pending"}'
```

You can also use Postman — send a `POST` request to `http://localhost:3000/orders` with a JSON body `{"amount": 100, "status": "pending"}`.

### What You Should See

Sender terminal:

```
MongoDB connected
Sender running on port 3000
✅ Webhook delivered successfully on first attempt
```

Receiver terminal:

```
Receiver running on port 4000
✅ Verified webhook payload: {
  "id": "...",
  "amount": 100,
  "status": "pending",
  "created_at": "..."
}
```

### Testing Retry Behavior

Stop the receiver, send a request, and watch the sender start retrying. Start the receiver back up within 13 seconds — the next retry will hit it and you'll see the verified payload appear in the receiver terminal.

Depending on when you restart the receiver, you'll see something like:

```
Webhook initial attempt failed. Retrying in 1000ms...
Webhook retry 1 failed. Retrying in 3000ms...
✅ Webhook delivered successfully on retry 2
```

The exact retry number depends on how quickly the receiver comes back up.

The client already got their `201` the moment the order was created. All of this is happening completely in the background.
