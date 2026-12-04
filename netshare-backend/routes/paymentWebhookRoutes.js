import express from "express";
import { processSafepayWebhook } from "../services/safepayCheckoutService.js";
import logger from "../lib/logger.js";

const router = express.Router();

// POST /api/payments/safepay/webhook
// Note: Mounted before express.json()/sanitizeInputs using express.raw({ type: 'application/json' })
// so raw unparsed Buffer bytes are preserved for strict HMAC signature verification.
router.post("/safepay/webhook", async (req, res) => {
  try {
    const rawBody = req.rawBody || req.body;
    const result = await processSafepayWebhook({
      rawBody,
      headers: req.headers,
    });

    return res.status(200).json({
      received: true,
      duplicate: Boolean(result.duplicate),
      eventId: result.event?.eventId || null,
      processingStatus: result.event?.processingStatus || null,
    });
  } catch (error) {
    logger.warn(
      { status: error.status || 500, err: error.message },
      "Safepay webhook rejected or failed"
    );
    return res.status(error.status || 500).json({
      received: false,
      message: error.status ? error.message : "Webhook processing failed",
    });
  }
});

export default router;
