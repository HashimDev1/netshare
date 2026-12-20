import CreditTransaction from '../models/CreditTransaction.js';
import TaskResult from '../models/TaskResult.js';
import ScreenshotArtifact from '../models/ScreenshotArtifact.js';

const taskNodeFilter = { nodeId: { $type: 'objectId' } };
const isCurrentTaskResultNodeIndex = index =>
  index?.unique === true &&
  index?.partialFilterExpression?.nodeId?.$type === 'objectId';

const idempotencyFilter = { idempotencyKey: { $type: 'string' } };

const isCurrentIdempotencyIndex = index =>
  index?.unique === true &&
  index?.sparse !== true &&
  index?.partialFilterExpression?.idempotencyKey?.$type === 'string';

const listIndexesOrEmpty = async collection => {
  try {
    return await collection.indexes();
  } catch (error) {
    if (error?.code === 26 || error?.codeName === 'NamespaceNotFound') return [];
    throw error;
  }
};

export const ensureFinancialIndexes = async () => {
  const collection = CreditTransaction.collection;
  const duplicates = await collection.aggregate([
    { $match: idempotencyFilter },
    { $group: { _id: '$idempotencyKey', count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $limit: 20 },
  ]).toArray();

  if (duplicates.length) {
    const error = new Error(
      `Credit transaction index migration blocked: ${duplicates.length} duplicate idempotency key group(s). Resolve them before restart.`
    );
    error.code = 'FINANCIAL_INDEX_CONFLICT';
    error.details = duplicates.map(group => ({
      keyPrefix: String(group._id).split(':', 1)[0],
      count: group.count,
    }));
    throw error;
  }

  const indexes = await listIndexesOrEmpty(collection);
  const existing = indexes.find(index => index.name === 'idempotencyKey_1');
  if (existing && !isCurrentIdempotencyIndex(existing)) {
    // Startup has not accepted traffic yet and duplicate keys were ruled out.
    await collection.dropIndex(existing.name);
  }
  await collection.createIndex(
    { idempotencyKey: 1 },
    {
      name: 'idempotencyKey_1',
      unique: true,
      partialFilterExpression: idempotencyFilter,
    }
  );

  // Migrate legacy non-partial TaskResult { taskId, nodeId } unique index so Cloud/External
  // runs (where nodeId is null) can coexist cleanly with exactly-once node deduplication.
  const trCollection = TaskResult.collection;
  const trIndexes = await listIndexesOrEmpty(trCollection);
  const strayNamed = trIndexes.find(index => index.name === 'taskId_nodeId_objectid_unique');
  if (strayNamed) {
    await trCollection.dropIndex(strayNamed.name);
  }
  const existingTr = trIndexes.find(index => index.name === 'taskId_1_nodeId_1');
  if (existingTr && !isCurrentTaskResultNodeIndex(existingTr)) {
    await trCollection.dropIndex(existingTr.name);
  }
  await TaskResult.createIndexes();
};

// Screenshot artifacts used to allow one active artifact per task. Real-device page-load runs
// upload a final PNG plus filmstrip frames, so uniqueness is now per { taskId, role, frameIndex }.
export const ensureScreenshotArtifactIndexes = async () => {
  const collection = ScreenshotArtifact.collection;
  const indexes = await listIndexesOrEmpty(collection);
  const legacy = indexes.find(index => index.name === 'taskId_1' && index.unique === true);
  if (legacy) await collection.dropIndex(legacy.name);
  await ScreenshotArtifact.createIndexes();
};
