import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import mongoose from 'mongoose';
import config from '../config/env.js';

const storageError = (message, status = 500, code = 'STORAGE_ERROR') =>
  Object.assign(new Error(message), { status, statusCode: status, code, isOperational: true });

const SAFE_KEY_RE = /^[a-z0-9][a-z0-9/_.-]{1,180}$/i;

export class ObjectStorageAdapter {
  get mode() { return 'abstract'; }
  get durableAcrossInstances() { return false; }
  async put(_key, _buffer, _metadata = {}) { throw storageError('Object storage not implemented', 503, 'STORAGE_UNAVAILABLE'); }
  async get(_key) { throw storageError('Object storage not implemented', 503, 'STORAGE_UNAVAILABLE'); }
  async delete(_key) { throw storageError('Object storage not implemented', 503, 'STORAGE_UNAVAILABLE'); }
  async exists(_key) { return false; }
}

/**
 * Private filesystem storage for development / single-node deployments.
 */
export class LocalPrivateObjectStore extends ObjectStorageAdapter {
  constructor(rootDirectory) {
    super();
    this.rootDirectory = path.resolve(rootDirectory);
  }

  get mode() { return 'local_private'; }
  get durableAcrossInstances() { return false; }

  resolveSafePath(key) {
    if (typeof key !== 'string' || !SAFE_KEY_RE.test(key) || key.includes('..')) {
      throw storageError('Invalid storage object key', 400, 'INVALID_STORAGE_KEY');
    }
    const candidate = path.resolve(this.rootDirectory, key);
    if (!candidate.startsWith(`${this.rootDirectory}${path.sep}`)) {
      throw storageError('Storage path traversal blocked', 400, 'PATH_TRAVERSAL_REJECTED');
    }
    return candidate;
  }

  async put(key, bytes) {
    const dest = this.resolveSafePath(key);
    await fs.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
    await fs.writeFile(dest, bytes, { mode: 0o600 });
    return {
      key,
      sizeBytes: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      storageProvider: this.mode,
    };
  }

  async get(key) {
    try {
      return await fs.readFile(this.resolveSafePath(key));
    } catch (error) {
      if (error?.code === 'ENOENT') throw storageError('Stored object not found', 404, 'OBJECT_NOT_FOUND');
      throw error;
    }
  }

  async delete(key) {
    try {
      await fs.unlink(this.resolveSafePath(key));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }

  async exists(key) {
    try {
      await fs.access(this.resolveSafePath(key));
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * MongoDB GridFS storage adapter for persistent multi-instance deployments when S3/R2 is not configured.
 */
export class MongoGridFsObjectStore extends ObjectStorageAdapter {
  constructor(bucketName = 'netshare_intelligence_objects') {
    super();
    this.bucketName = bucketName;
  }

  get mode() { return 'mongodb_gridfs'; }
  get durableAcrossInstances() { return true; }

  #bucket() {
    if (!mongoose.connection?.db) {
      throw storageError('Database connection unavailable for GridFS storage', 503, 'STORAGE_UNAVAILABLE');
    }
    return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: this.bucketName });
  }

  async put(key, bytes, metadata = {}) {
    if (typeof key !== 'string' || !SAFE_KEY_RE.test(key) || key.includes('..')) {
      throw storageError('Invalid storage object key', 400, 'INVALID_STORAGE_KEY');
    }
    const bucket = this.#bucket();
    const existing = await bucket.find({ filename: key }).limit(1).toArray();
    for (const file of existing) {
      await bucket.delete(file._id);
    }
    await new Promise((resolve, reject) => {
      const stream = bucket.openUploadStream(key, {
        metadata: { ...metadata, uploadedAt: new Date().toISOString() },
      });
      stream.once('finish', resolve);
      stream.once('error', reject);
      stream.end(bytes);
    });
    return {
      key,
      sizeBytes: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      storageProvider: this.mode,
    };
  }

  async get(key) {
    const bucket = this.#bucket();
    const files = await bucket.find({ filename: key }).limit(1).toArray();
    if (!files.length) throw storageError('Stored object not found', 404, 'OBJECT_NOT_FOUND');
    return await new Promise((resolve, reject) => {
      const chunks = [];
      const stream = bucket.openDownloadStream(files[0]._id);
      stream.on('data', chunk => chunks.push(chunk));
      stream.once('end', () => resolve(Buffer.concat(chunks)));
      stream.once('error', reject);
    });
  }

  async delete(key) {
    const bucket = this.#bucket();
    const files = await bucket.find({ filename: key }).toArray();
    for (const file of files) {
      await bucket.delete(file._id);
    }
  }

  async exists(key) {
    const bucket = this.#bucket();
    const files = await bucket.find({ filename: key }).limit(1).toArray();
    return files.length > 0;
  }
}

const resolveProductionProvider = () => {
  const raw = String(process.env.INTELLIGENCE_STORAGE_PROVIDER || 'gridfs').trim().toLowerCase();
  if (raw === 'disabled' || raw === 'none') return 'disabled';
  if (raw === 'gridfs' || raw === 'external' || raw === 'mongo') return 'gridfs';
  return raw;
};

let activeStore = !config.isProduction
  ? (String(process.env.INTELLIGENCE_STORAGE_PROVIDER || '').trim().toLowerCase() === 'gridfs'
      ? new MongoGridFsObjectStore()
      : new LocalPrivateObjectStore(process.env.INTELLIGENCE_STORAGE_DIR || './private/intelligence-objects'))
  : (resolveProductionProvider() === 'gridfs'
      ? new MongoGridFsObjectStore()
      : null);

export const configureIntelligenceObjectStore = (store) => {
  if (store != null && !(store instanceof ObjectStorageAdapter)) {
    throw storageError('Invalid intelligence object storage adapter');
  }
  activeStore = store;
};

export const getIntelligenceObjectStore = () => {
  if (!activeStore) {
    const prodProvider = resolveProductionProvider();
    if (!config.isProduction) {
      activeStore = String(process.env.INTELLIGENCE_STORAGE_PROVIDER || '').trim().toLowerCase() === 'gridfs'
        ? new MongoGridFsObjectStore()
        : new LocalPrivateObjectStore(process.env.INTELLIGENCE_STORAGE_DIR || './private/intelligence-objects');
    } else if (prodProvider === 'gridfs') {
      activeStore = new MongoGridFsObjectStore();
    } else {
      throw storageError(
        'Persistent intelligence object storage is not configured (set INTELLIGENCE_STORAGE_PROVIDER=gridfs or configure external store)',
        503,
        'STORAGE_UNAVAILABLE'
      );
    }
  }
  return activeStore;
};

export const getStorageCapabilityStatus = () => ({
  configured: Boolean(activeStore),
  mode: activeStore?.mode || 'unconfigured',
  durableAcrossInstances: Boolean(activeStore?.durableAcrossInstances),
  limitation: activeStore?.durableAcrossInstances
    ? null
    : 'Using local private filesystem storage; set INTELLIGENCE_STORAGE_PROVIDER=gridfs or mount shared volume/object storage for multi-instance production deployments.',
});
