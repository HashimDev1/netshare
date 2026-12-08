import axiosInstance from "./axiosInstance";

export const getWalletSummary = async () => (await axiosInstance.get("/wallet")).data;

export const getWalletTransactions = async (params = {}) =>
  (await axiosInstance.get("/wallet/transactions", { params })).data;

export const getWalletTransactionById = async (id) =>
  (await axiosInstance.get(`/wallet/transactions/${encodeURIComponent(id)}`)).data;

export const getTopUpConfig = async () =>
  (await axiosInstance.get("/wallet/top-up-config")).data;

export const createTopUpQuote = async ({ creditsRequested, paymentMethod }) =>
  (await axiosInstance.post("/wallet/top-ups/quote", { creditsRequested, paymentMethod })).data;

export const initiateSafepayTopUp = async ({
  quoteReference,
  creditsRequested,
  expectedAmountPkr,
  idempotencyKey,
  successUrl,
  cancelUrl,
}) =>
  (
    await axiosInstance.post(
      "/wallet/top-ups/safepay",
      { quoteReference, creditsRequested, expectedAmountPkr, idempotencyKey, successUrl, cancelUrl },
      { headers: idempotencyKey ? { "idempotency-key": idempotencyKey } : undefined }
    )
  ).data;

export const submitManualBankTopUp = async ({
  creditsRequested,
  quoteReference,
  expectedAmountPkr,
  paymentMethod,
  referenceNumber,
  proofMime,
  proofBase64,
}) =>
  (
    await axiosInstance.post("/wallet/top-ups", {
      amount: creditsRequested,
      creditsRequested,
      quoteReference,
      expectedAmountPkr,
      paymentMethod,
      referenceNumber,
      proofMime,
      proofBase64,
    })
  ).data;

export const getMyTopUps = async () => (await axiosInstance.get("/wallet/top-ups")).data;

export const getMyTopUpById = async (idOrRef) =>
  (await axiosInstance.get(`/wallet/top-ups/${encodeURIComponent(idOrRef)}`)).data;

export const verifyMyTopUp = async (idOrRef) =>
  (await axiosInstance.post(`/wallet/top-ups/${encodeURIComponent(idOrRef)}/verify`)).data;

export const cancelMyTopUp = async (idOrRef) =>
  (await axiosInstance.post(`/wallet/top-ups/${encodeURIComponent(idOrRef)}/cancel`)).data;

export const downloadTopUpReceipt = async (idOrRef) =>
  (
    await axiosInstance.get(`/wallet/top-ups/${encodeURIComponent(idOrRef)}/receipt`, {
      responseType: "blob",
    })
  ).data;
