import express from "express";
import dotenv from "dotenv";
import { connectDB } from "../db/connect";
import { Order } from "../models/Order";
import axios from "axios";
import crypto from "crypto";
import { retryWithBackoff } from "../shared/retry";

dotenv.config();

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;

app.post("/orders", async (req, res) => {
  try {
    const { amount, status } = req.body;

    const order = await Order.create({ amount, status });

    const payload = {
      id: order._id,
      amount: order.amount,
      status: order.status,
      created_at: order.created_at,
    };

    // Serialize once. This exact string is what gets signed AND sent.
    const rawBody = JSON.stringify(payload);
    const timestamp = Math.floor(Date.now() / 1000);
    const secret = process.env.WEBHOOK_SECRET as string;
    const webhookUrl = process.env.WEBHOOK_URL as string;

    const signature = crypto
      .createHmac("sha256", secret)
      .update(`${timestamp}.${rawBody}`)
      .digest("hex");

    // Fire and forget — decoupled from this response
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
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Error creating order" });
  }
});

const startServer = async () => {
  await connectDB();
  app.listen(PORT, () => {
    console.log(`Sender running on port ${PORT}`);
  });
};

startServer();
