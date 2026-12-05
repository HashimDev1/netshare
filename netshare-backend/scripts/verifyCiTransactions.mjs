import mongoose from 'mongoose';

const COLL_NAME = 'citransactionchecks';
const MAX_TX_ATTEMPTS = 5;

const isTransientTxError = (err) => {
  if (!err) return false;
  if (typeof err.hasErrorLabel === 'function') {
    if (err.hasErrorLabel('TransientTransactionError') || err.hasErrorLabel('UnknownTransactionCommitResult')) {
      return true;
    }
  }
  const labels = Array.isArray(err.errorLabels) ? err.errorLabels : [];
  if (labels.includes('TransientTransactionError') || labels.includes('UnknownTransactionCommitResult')) {
    return true;
  }
  return err.code === 112 || err.codeName === 'WriteConflict' || /WriteConflict|TransientTransactionError/i.test(err.message || '');
};

const ensureCollectionIdempotent = async (db) => {
  const existing = await db.listCollections({ name: COLL_NAME }, { nameOnly: true }).toArray();
  if (existing.length > 0) return;
  try {
    await db.createCollection(COLL_NAME);
  } catch (err) {
    // Ignore NamespaceExists (48) or concurrent creation before transaction starts
    if (err?.code === 48 || err?.codeName === 'NamespaceExists' || /already exists/i.test(err?.message || '')) {
      return;
    }
    throw err;
  }
};

const runWithBoundedTxRetry = async (fn) => {
  let lastErr;
  for (let attempt = 1; attempt <= MAX_TX_ATTEMPTS; attempt += 1) {
    const session = await mongoose.startSession();
    try {
      session.startTransaction({
        readConcern: { level: 'majority' },
        writeConcern: { w: 'majority' },
      });
      const result = await fn(session, attempt);
      if (session.inTransaction()) {
        await session.commitTransaction();
      }
      return result;
    } catch (err) {
      lastErr = err;
      if (session.inTransaction()) {
        await session.abortTransaction().catch(() => {});
      }
      if (!isTransientTxError(err) || attempt === MAX_TX_ATTEMPTS) {
        throw err;
      }
      await new Promise(resolve => setTimeout(resolve, 100 * attempt));
    } finally {
      await session.endSession().catch(() => {});
    }
  }
  throw lastErr;
};

async function verifyTransactions() {
  const uri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/netshare_ci_test_db?replicaSet=rs0';
  await mongoose.connect(uri);
  const db = mongoose.connection.db;

  const schema = new mongoose.Schema(
    { name: String, step: String },
    { collection: COLL_NAME, autoCreate: false, autoIndex: false }
  );
  const TestColl = mongoose.models.CiTransactionCheck || mongoose.model('CiTransactionCheck', schema);

  try {
    // Idempotently pre-initialize collection outside any transaction to prevent MongoDB Error 112 WriteConflict
    await ensureCollectionIdempotent(db);

    const marker = `tx_commit_${Date.now()}`;
    await runWithBoundedTxRetry(async (session) => {
      await TestColl.create([{ name: marker, step: 'commit_check' }], { session });
      const insideTx = await TestColl.findOne({ name: marker }).session(session).lean();
      if (!insideTx) {
        throw new Error('Failed to read uncommitted write inside active ACID transaction.');
      }
    });

    const persisted = await TestColl.findOne({ name: marker }).lean();
    if (!persisted) {
      throw new Error('Committed transaction write was not persisted.');
    }

    // Verify rollback atomicity via explicit abortTransaction
    const abortMarker = `tx_abort_${Date.now()}`;
    const abortSession = await mongoose.startSession();
    try {
      abortSession.startTransaction();
      await TestColl.create([{ name: abortMarker, step: 'abort_check' }], { session: abortSession });
      await abortSession.abortTransaction();
    } finally {
      await abortSession.endSession().catch(() => {});
    }

    const rolledBack = await TestColl.findOne({ name: abortMarker }).lean();
    if (rolledBack) {
      throw new Error('Aborted transaction write leaked outside transaction boundary.');
    }

    console.log('SUCCESS: MongoDB replica set ACID transactions (commit + rollback) verified.');
  } finally {
    await mongoose.connection.dropCollection(COLL_NAME).catch((err) => {
      if (err?.code !== 26 && err?.codeName !== 'NamespaceNotFound') {
        console.warn('Warning: failed to drop CI transaction check collection:', err.message);
      }
    });
    await mongoose.disconnect().catch(() => {});
  }
}

verifyTransactions().catch((err) => {
  console.error('FATAL: MongoDB transaction verification failed:', err);
  process.exit(1);
});
