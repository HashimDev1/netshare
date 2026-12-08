import express from "express";
import {
  getWallet,
  getTransactions,
  getTransactionById,
  addDemoCredit,
} from "../controllers/walletController.js";
import { protect } from "../middleware/authMiddleware.js";
import { allowRoles } from "../middleware/roleMiddleware.js";
import { developmentOnly } from "../middleware/productionGuard.js";
import {
  getTopUpConfig,
  createTopUpQuote,
  initiateSafepayWalletTopUp,
  submitTopUp,
  myTopUps,
  getMyTopUpById,
  verifyMyTopUpPayment,
  cancelMyTopUpPayment,
  downloadMyTopUpReceipt,
  submitWithdrawal,
  myWithdrawals,
} from "../controllers/paymentController.js";

const router = express.Router();

router.get("/", protect, getWallet);
router.get("/transactions", protect, getTransactions);
router.get("/transactions/:id", protect, getTransactionById);
router.get("/top-up-config", protect, getTopUpConfig);
router.post("/top-ups/quote", protect, createTopUpQuote);
router.post("/top-ups/safepay", protect, initiateSafepayWalletTopUp);
router.get("/top-ups", protect, myTopUps);
router.post("/top-ups", protect, submitTopUp);
router.get("/top-ups/:id", protect, getMyTopUpById);
router.post("/top-ups/:id/verify", protect, verifyMyTopUpPayment);
router.post("/top-ups/:id/cancel", protect, cancelMyTopUpPayment);
router.get("/top-ups/:id/receipt", protect, downloadMyTopUpReceipt);
router.get("/withdrawals", protect, myWithdrawals);
router.post("/withdrawals", protect, allowRoles("node_participant", "both"), submitWithdrawal);

router.post(
  "/demo-credit",
  developmentOnly,
  protect,
  allowRoles("admin"),
  addDemoCredit
);

export default router;
