import {
  createDocumentUploadGrant,
  readDocumentArtifact,
  storeDocumentUpload,
} from '../services/documentArtifactService.js';

const grantFields = new Set(['nodeId', 'routingSessionId', 'contentType', 'sizeBytes', 'sha256']);

export const authorizeDocumentUpload = async (req, res, next) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) ||
        Object.keys(req.body).some(k => !grantFields.has(k))) {
      return res.status(400).json({ message: 'Invalid document upload grant request' });
    }
    const grant = await createDocumentUploadGrant({
      taskId: req.params.id,
      nodeId: req.body.nodeId,
      routingSessionId: req.body.routingSessionId,
      userId: req.user._id,
      contentType: req.body.contentType,
      sizeBytes: req.body.sizeBytes,
      sha256: req.body.sha256,
    });
    return res.status(201).json(grant);
  } catch (error) {
    return next(error);
  }
};

export const uploadDocumentArtifact = async (req, res, next) => {
  try {
    const artifact = await storeDocumentUpload({
      taskId: req.params.id,
      artifactId: req.params.artifactId,
      userId: req.user._id,
      grantToken: req.get('X-NetShare-Artifact-Grant'),
      contentType: req.get('Content-Type')?.split(';', 1)[0]?.toLowerCase(),
      bytes: req.body,
    });
    return res.status(201).json({ artifact });
  } catch (error) {
    return next(error);
  }
};

export const downloadDocumentArtifact = async (req, res, next) => {
  try {
    const artifact = await readDocumentArtifact({
      taskId: req.params.id,
      artifactId: req.params.artifactId,
      userId: req.user._id,
      isAdmin: req.user.role === 'admin',
    });
    const ext = artifact.contentType === 'application/pdf'
      ? 'pdf'
      : artifact.contentType === 'text/csv'
        ? 'csv'
        : artifact.contentType === 'text/markdown'
          ? 'md'
          : artifact.contentType === 'application/json'
            ? 'json'
            : artifact.contentType === 'text/html'
              ? 'html'
              : 'txt';
    res.set({
      'Content-Type': artifact.contentType,
      'Content-Length': String(artifact.sizeBytes),
      'Content-Disposition': `attachment; filename="netshare-doc-${req.params.artifactId}.${ext}"`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'private, no-store, max-age=0',
    });
    return res.status(200).send(artifact.bytes);
  } catch (error) {
    return next(error);
  }
};
