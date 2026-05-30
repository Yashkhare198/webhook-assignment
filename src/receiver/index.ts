import express, { Request, Response } from "express";
import dotenv from "dotenv";
import crypto from "crypto";

dotenv.config();

const app = express();

app.use(express.raw({ type: "application/json" }));

const PORT = process.env.RECEIVER_PORT || 4000;
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET as string;

app.post("/webhook", (req: Request, res: Response) => {
  const signature = req.headers["x-webhook-signature"] as string;
  const timestamp = req.headers["x-webhook-timestamp"] as string;

  // 400 — headers are missing entirely
  if (!signature || !timestamp) {
    return res.status(400).json({
      message:
        "Missing required headers: X-Webhook-Signature and X-Webhook-Timestamp",
    });
  }

  // 400 — timestamp is not a valid number
  const ts = parseInt(timestamp, 10);
  if (isNaN(ts)) {
    return res.status(400).json({
      message: "X-Webhook-Timestamp must be a Unix timestamp integer",
    });
  }

  // 408 — timestamp is too old
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > 300) {
    return res.status(408).json({
      message: "Webhook timestamp is too old. Possible replay attack.",
    });
  }

  const rawBody = req.body as Buffer;

  const expectedSignature = crypto
    .createHmac("sha256", WEBHOOK_SECRET)
    .update(`${timestamp}.${rawBody.toString()}`)
    .digest("hex");

  // 401 — signature doesn't match
  // timingSafeEqual avoids timing attacks that === is vulnerable to
  const sigBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expectedSignature);

  if (
    sigBuffer.length !== expectedBuffer.length ||
    !crypto.timingSafeEqual(sigBuffer, expectedBuffer)
  ) {
    return res.status(401).json({ message: "Invalid signature" });
  }

  // Signature is valid — parse and log
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody.toString());
  } catch {
    return res.status(422).json({ message: "Payload is not valid JSON" });
  }

  console.log("✅ Verified webhook payload:", JSON.stringify(payload, null, 2));

  return res.status(200).json({ message: "Webhook received and verified" });
});

app.listen(PORT, () => {
  console.log(`Receiver running on port ${PORT}`);
});
