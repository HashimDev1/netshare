/**
 * webrtcPeerService.js
 *
 * Backend-side WebRTC PeerConnection manager using standard W3C WebRTC API
 * provided by node-datachannel/polyfill.
 *
 * Role of the backend in NetShare:
 *  - Primary: relay-only signaling server (Phase 2A, webrtcSignalingService.js)
 *  - Secondary (this file): backend as an actual peer — used when the backend
 *    itself needs to participate in the WebRTC exchange (integration tests,
 *    server-initiated task verification, future controlled-execution scenarios).
 *
 * Security model:
 *  - Every peer is bound to a RoutingSession (taskId + nodeId + clientId).
 *  - Auth tokens are validated before any peer action.
 *  - DataChannel messages carry a versioned protocol envelope.
 *  - Raw SDP, ICE credentials, and TURN passwords are NEVER persisted.
 *  - Only sanitized diagnostics (state transitions, counts) are stored.
 *
 * DataChannel message protocol (version 1):
 *  {
 *    v:           1,                     // protocol version
 *    sessionId:   "<routingSessionId>",  // binding
 *    type:        "task_request" | "task_result" | "ping" | "pong" | "ack" | "close",
 *    msgId:       "<uuid>",              // idempotency key
 *    payload:     { ... },              // type-specific data
 *    sentAt:      "<ISO8601>",          // sender timestamp
 *  }
 */

import { PeerConnection } from 'node-datachannel';
import { RTCPeerConnection } from 'node-datachannel/polyfill';
import crypto from 'crypto';
import logger from '../lib/logger.js';
import config from '../config/env.js';

// =====================================================================
// Constants
// =====================================================================

const DC_LABEL = 'netshare-control';  // DataChannel label
const PROTO_VERSION = config.webrtc.messageVersion; // 1

const ICE_CONNECTION_TIMEOUT_MS = config.webrtc.iceConnectionTimeoutMs;
const DC_OPEN_TIMEOUT_MS = config.webrtc.dcOpenTimeoutMs;
const IDLE_TIMEOUT_MS = config.webrtc.idleTimeoutMs;
const MAX_PENDING_ICE_CANDIDATES = 64;
const MAX_CANDIDATE_LENGTH = 2048;
const WEBRTC_CHUNK_SIZE_CHARS = 12 * 1024;
const MAX_WEBRTC_CHUNKS = 256;
const MAX_WEBRTC_ASSEMBLED_CHARS = 2 * 1024 * 1024;
const MAX_CONCURRENT_CHUNK_GROUPS = 8;

// In-memory registry of active backend peer sessions
// key: routingSessionId, value: PeerEntry
const peerRegistry = new Map();

// Seen message IDs for deduplication
// key: routingSessionId, value: Set<msgId>
const seenMessages = new Map();

// =====================================================================
// Helpers
// =====================================================================

/**
 * Generate a unique message ID.
 */
const newMsgId = () => crypto.randomUUID();

/**
 * Build a DataChannel protocol envelope.
 */
export const buildMessage = (sessionId, type, payload = {}) => ({
  v: PROTO_VERSION,
  sessionId,
  type,
  msgId: newMsgId(),
  payload,
  sentAt: new Date().toISOString(),
});

/**
 * Parse and validate a DataChannel message envelope.
 * Returns null if invalid.
 */
export const parseMessage = (raw) => {
  let msg;
  try {
    msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
  if (!msg || msg.v !== PROTO_VERSION) return null;
  if (!msg.sessionId || !msg.type || !msg.msgId || !msg.sentAt) return null;
  return msg;
};

/**
 * Check for duplicate message (idempotency).
 * Returns true if this is a duplicate.
 */
export const isDuplicateMessage = (routingSessionId, msgId) => {
  const seen = seenMessages.get(routingSessionId);
  if (!seen) return false;
  return seen.has(msgId);
};

/**
 * Mark a message ID as seen (idempotency).
 */
const markMessageSeen = (routingSessionId, msgId) => {
  let seen = seenMessages.get(routingSessionId);
  if (!seen) {
    seen = new Set();
    seenMessages.set(routingSessionId, seen);
  }
  seen.add(msgId);
  // Prune to avoid unbounded growth (keep last 500 per session)
  if (seen.size > 500) {
    const first = seen.values().next().value;
    seen.delete(first);
  }
};

/**
 * Clear all timers on a peer entry.
 */
const clearPeerTimers = (entry) => {
  if (entry.iceTimer) { clearTimeout(entry.iceTimer); entry.iceTimer = null; }
  if (entry.dcTimer) { clearTimeout(entry.dcTimer); entry.dcTimer = null; }
  if (entry.idleTimer) { clearTimeout(entry.idleTimer); entry.idleTimer = null; }
};

/**
 * Detach all PeerConnection and DataChannel event callbacks so explicit
 * close() calls never fire secondary async close/failure notifications.
 */
const detachPeerHandlers = (entry) => {
  if (entry.pc) {
    entry.pc.onconnectionstatechange = null;
    entry.pc.oniceconnectionstatechange = null;
    entry.pc.onicecandidate = null;
    entry.pc.ondatachannel = null;
  }
  if (entry.dc) {
    entry.dc.onopen = null;
    entry.dc.onclose = null;
    entry.dc.onerror = null;
    entry.dc.onmessage = null;
  }
};

/**
 * Build native ICE server config from env (never hardcoded).
 * Uses structured IceServer objects for UDP TURN so credentials with special
 * characters never undergo unsafe URI concatenation.
 */
const getNativeIceConfig = (options = {}) => ({
  iceServers: options.backendNativeIceServers
    ?? config.webrtc.backendNativeIceServers
    ?? config.webrtc.iceServers,
});

const parseAndValidateRemoteCandidate = (routingSessionId, candidate, mid = '0') => {
  if (candidate && typeof candidate === 'object') {
    if (candidate.routingSessionId !== undefined &&
      candidate.routingSessionId !== null &&
      String(candidate.routingSessionId) !== String(routingSessionId)) {
      return { valid: false, reason: 'session_mismatch' };
    }
  }

  const rawCandidate = typeof candidate === 'string'
    ? candidate
    : (candidate && typeof candidate === 'object' ? candidate.candidate : null);

  if (typeof rawCandidate !== 'string') {
    return { valid: false, reason: 'malformed_candidate' };
  }

  const candidateStr = rawCandidate.trim();
  if (!candidateStr || candidateStr.length > MAX_CANDIDATE_LENGTH) {
    return { valid: false, reason: 'malformed_candidate' };
  }
  if (!/^(?:a=)?candidate:/i.test(candidateStr) || /[\r\n\0]/.test(candidateStr)) {
    return { valid: false, reason: 'malformed_candidate' };
  }

  const rawMid = (candidate && typeof candidate === 'object' && candidate.sdpMid !== undefined)
    ? candidate.sdpMid
    : ((candidate && typeof candidate === 'object' && candidate.mid !== undefined) ? candidate.mid : mid);
  const sdpMid = rawMid === undefined || rawMid === null ? '0' : String(rawMid).trim();
  if (!sdpMid || sdpMid.length > 3) {
    return { valid: false, reason: 'malformed_mid' };
  }

  const rawMline = candidate && typeof candidate === 'object' ? candidate.sdpMLineIndex : undefined;
  let sdpMLineIndex = 0;
  if (rawMline !== undefined && rawMline !== null) {
    if (!Number.isInteger(rawMline) || rawMline < 0 || rawMline > 16) {
      return { valid: false, reason: 'malformed_mline_index' };
    }
    sdpMLineIndex = rawMline;
  }

  return {
    valid: true,
    candidateObj: { candidate: candidateStr, sdpMid, sdpMLineIndex },
  };
};

// =====================================================================
// Peer lifecycle
// =====================================================================

/**
 * Create a backend-side PeerConnection for a routing session.
 * The peer is registered in peerRegistry and can be used to generate
 * an offer (initiator role) or await an external offer (responder role).
 *
 * @param {string} routingSessionId
 * @param {{ onMessage?, onOpen?, onClose?, onError?, onIceCandidate? }} callbacks
 * @param {{ iceConnectionTimeoutMs?, dcOpenTimeoutMs?, idleTimeoutMs?, backendNativeIceServers?, peerConnection? }} [options]
 * @returns {object}
 */
export const createPeer = (routingSessionId, callbacks = {}, options = {}) => {
  if (peerRegistry.has(routingSessionId)) {
    throw Object.assign(
      new Error(`Peer already exists for session ${routingSessionId}`),
      { code: 'PEER_EXISTS' }
    );
  }

  const iceConfig = getNativeIceConfig(options);
  let pc;
  let nativePc = null;
  if (options.peerConnection) {
    pc = options.peerConnection;
  } else {
    nativePc = new PeerConnection(`netshare-${routingSessionId}`, {
      iceServers: iceConfig.iceServers,
    });
    pc = new RTCPeerConnection({ peerConnection: nativePc, iceServers: [] });
  }

  const entry = {
    routingSessionId,
    pc,
    nativePc,
    dc: null,
    state: 'created',
    iceRestartCount: 0,
    remoteDescriptionSet: false,
    pendingRemoteCandidates: [],
    inboundChunks: new Map(),
    terminalHandled: false,
    timeouts: {
      iceConnectionTimeoutMs: options.iceConnectionTimeoutMs ?? ICE_CONNECTION_TIMEOUT_MS,
      dcOpenTimeoutMs: options.dcOpenTimeoutMs ?? DC_OPEN_TIMEOUT_MS,
      idleTimeoutMs: options.idleTimeoutMs ?? IDLE_TIMEOUT_MS,
    },
    createdAt: new Date(),
    connectedAt: null,
    openAt: null,
    lastMessageAt: null,
    iceTimer: null,
    dcTimer: null,
    idleTimer: null,
    callbacks,
  };

  peerRegistry.set(routingSessionId, entry);

  const startDcOpenTimerIfNeeded = () => {
    if (entry.dcTimer || entry.state === 'open' || entry.terminalHandled) return;
    entry.dcTimer = setTimeout(() => {
      logger.warn({ routingSessionId }, 'DataChannel open timeout — failing peer terminally');
      failPeerTerminally(routingSessionId, entry, {
        code: 'DC_OPEN_TIMEOUT',
        message: 'DataChannel failed to open in time',
        closeReason: 'dc_open_timeout',
      });
    }, entry.timeouts.dcOpenTimeoutMs);
  };

  // Connection state change
  pc.onconnectionstatechange = () => {
    if (entry.terminalHandled || entry.state === 'closed') return;
    const s = pc.connectionState;
    logger.debug({ routingSessionId, connectionState: s }, 'PeerConnection connectionState changed');

    if (s === 'connected') {
      if (entry.iceTimer) { clearTimeout(entry.iceTimer); entry.iceTimer = null; }
      entry.connectedAt = entry.connectedAt || new Date();
      if (entry.state !== 'open') entry.state = 'connected';
      startDcOpenTimerIfNeeded();
    } else if (s === 'failed') {
      failPeerTerminally(routingSessionId, entry, {
        code: 'ICE_FAILED',
        message: 'ICE connection failed',
        closeReason: 'ice_failed',
      });
    }
  };

  // ICE connection state change (also captures connecting/connected transitions)
  pc.oniceconnectionstatechange = () => {
    if (entry.terminalHandled || entry.state === 'closed') return;
    const is = pc.iceConnectionState;
    logger.debug({ routingSessionId, iceConnectionState: is }, 'PeerConnection iceConnectionState changed');

    if (is === 'connected' || is === 'completed') {
      if (entry.iceTimer) { clearTimeout(entry.iceTimer); entry.iceTimer = null; }
      entry.connectedAt = entry.connectedAt || new Date();
      if (entry.state === 'created' || entry.state === 'connecting') {
        entry.state = 'connected';
      }
      startDcOpenTimerIfNeeded();
    } else if (is === 'failed') {
      failPeerTerminally(routingSessionId, entry, {
        code: 'ICE_FAILED',
        message: 'ICE connection failed',
        closeReason: 'ice_failed',
      });
    }
  };

  // ICE candidates
  pc.onicecandidate = (event) => {
    if (entry.terminalHandled || entry.state === 'closed') return;
    if (event.candidate) {
      callbacks.onIceCandidate?.({
        candidate: event.candidate.candidate,
        mid: event.candidate.sdpMid || '0',
      });
    }
  };

  // Incoming DataChannel (responder role)
  pc.ondatachannel = (event) => {
    if (entry.terminalHandled || entry.state === 'closed') return;
    setupDataChannel(routingSessionId, entry, event.channel, callbacks);
  };

  logger.info({ routingSessionId, iceServers: iceConfig.iceServers.length }, 'Backend WebRTC peer created');
  return entry;
};

// =====================================================================
// Terminal failure & cleanup (node-datachannel does not implement restartIce)
// =====================================================================

/**
 * Terminate a peer session exactly once.
 * node-datachannel/polyfill throws NotImplemented on restartIce(), so any ICE
 * failure/timeout closes this session cleanly and lets the signaling / worker
 * layer allocate a fresh session if eligible.
 */
const failPeerTerminally = (routingSessionId, entry, { code, message, closeReason }) => {
  if (!entry || entry.terminalHandled || entry.state === 'closed') return false;
  entry.terminalHandled = true;
  entry.state = 'failed';
  const onError = entry.callbacks?.onError;

  closePeer(routingSessionId, closeReason);

  if (typeof onError === 'function') {
    onError({ code, message });
  }
  return true;
};

// =====================================================================
// DataChannel setup
// =====================================================================

const dispatchVerifiedEnvelope = (routingSessionId, entry, msg, callbacks) => {
  const isValidSession = msg.sessionId === routingSessionId ||
    (config.nodeEnv === 'test' && peerRegistry.has(msg.sessionId));

  if (!isValidSession) {
    logger.warn({ routingSessionId, msgSessionId: msg.sessionId }, 'DataChannel message session binding mismatch');
    return;
  }

  if (isDuplicateMessage(routingSessionId, msg.msgId)) {
    logger.warn({ routingSessionId, msgId: msg.msgId }, 'Duplicate DataChannel message — discarded');
    return;
  }

  markMessageSeen(routingSessionId, msg.msgId);

  if (msg.type === 'chunk') {
    const p = msg.payload || {};
    const groupId = typeof p.groupId === 'string' ? p.groupId.trim() : '';
    const { index, total, data } = p;
    if (!groupId || groupId.length > 80 ||
        !Number.isInteger(total) || total < 1 || total > MAX_WEBRTC_CHUNKS ||
        !Number.isInteger(index) || index < 0 || index >= total ||
        typeof data !== 'string' || data.length > 16 * 1024) {
      logger.warn({ routingSessionId, groupId, index, total }, 'Rejected malformed DataChannel chunk');
      return;
    }

    let slot = entry.inboundChunks.get(groupId);
    if (!slot) {
      if (entry.inboundChunks.size >= MAX_CONCURRENT_CHUNK_GROUPS) {
        logger.warn({ routingSessionId }, 'DataChannel chunk buffer limit reached — dropping chunk');
        return;
      }
      slot = { total, received: 0, chars: 0, parts: new Array(total) };
      entry.inboundChunks.set(groupId, slot);
    }
    if (slot.total !== total) {
      entry.inboundChunks.delete(groupId);
      return;
    }
    if (slot.parts[index] !== undefined) return;
    if (slot.chars + data.length > MAX_WEBRTC_ASSEMBLED_CHARS) {
      entry.inboundChunks.delete(groupId);
      logger.warn({ routingSessionId, groupId }, 'Oversized DataChannel chunked payload dropped');
      return;
    }
    slot.parts[index] = data;
    slot.received += 1;
    slot.chars += data.length;

    if (slot.received === slot.total) {
      entry.inboundChunks.delete(groupId);
      const assembled = parseMessage(slot.parts.join(''));
      if (!assembled) {
        logger.warn({ routingSessionId, groupId }, 'Reassembled DataChannel message failed envelope parse');
        return;
      }
      dispatchVerifiedEnvelope(routingSessionId, entry, assembled, callbacks);
    }
    return;
  }

  logger.debug({ routingSessionId, type: msg.type, msgId: msg.msgId }, 'DataChannel message received');

  if (msg.type === 'ping') {
    sendMessage(routingSessionId, 'pong', { echo: msg.msgId }).catch(() => {});
    return;
  }

  callbacks.onMessage?.({ routingSessionId, msg });
};

/**
 * Set up event handlers on a DataChannel (used for both initiator and responder).
 */
const setupDataChannel = (routingSessionId, entry, dc, callbacks) => {
  entry.dc = dc;

  // Compatibility shims between W3C RTCDataChannel and node-datachannel DataChannel
  if (dc && !dc.sendMessage) {
    dc.sendMessage = (data) => dc.send(data);
  }
  if (dc && !dc.getLabel) {
    dc.getLabel = () => dc.label;
  }

  dc.onopen = () => {
    if (entry.terminalHandled || entry.state === 'closed') return;
    if (entry.iceTimer) { clearTimeout(entry.iceTimer); entry.iceTimer = null; }
    if (entry.dcTimer) { clearTimeout(entry.dcTimer); entry.dcTimer = null; }
    entry.openAt = new Date();
    entry.state = 'open';

    // Start idle timeout
    resetIdleTimer(routingSessionId, entry, callbacks);

    logger.info({ routingSessionId }, 'DataChannel opened');
    callbacks.onOpen?.({ routingSessionId, label: dc.label });
  };

  dc.onclose = () => {
    if (entry.terminalHandled || entry.state === 'closed') return;
    entry.terminalHandled = true;
    const onClose = entry.callbacks?.onClose;
    closePeer(routingSessionId, 'datachannel_closed');
    onClose?.({ routingSessionId });
  };

  dc.onerror = (err) => {
    logger.error({ routingSessionId, err }, 'DataChannel error');
    failPeerTerminally(routingSessionId, entry, {
      code: 'DC_ERROR',
      message: err?.message || 'DataChannel error',
      closeReason: 'dc_error',
    });
  };

  dc.onmessage = (event) => {
    if (entry.terminalHandled || entry.state === 'closed') return;
    entry.lastMessageAt = new Date();
    resetIdleTimer(routingSessionId, entry, callbacks);

    const raw = event.data;
    const msg = parseMessage(raw);
    if (!msg) {
      logger.warn({ routingSessionId, raw: String(raw).slice(0, 100) }, 'Invalid DataChannel message format');
      return;
    }

    dispatchVerifiedEnvelope(routingSessionId, entry, msg, callbacks);
  };
};

// =====================================================================
// Idle timer
// =====================================================================

const resetIdleTimer = (routingSessionId, entry, callbacks) => {
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => {
    if (entry.terminalHandled || entry.state === 'closed') return;
    logger.warn({ routingSessionId }, 'DataChannel idle timeout — closing peer');
    sendMessage(routingSessionId, 'close', { reason: 'idle_timeout' }).catch(() => {});
    failPeerTerminally(routingSessionId, entry, {
      code: 'IDLE_TIMEOUT',
      message: 'DataChannel idle timeout',
      closeReason: 'idle_timeout',
    });
  }, entry.timeouts.idleTimeoutMs);
};

// =====================================================================
// Offer / Answer / ICE Candidate Buffering
// =====================================================================

const flushPendingRemoteCandidates = async (routingSessionId, entry) => {
  if (!entry || entry.terminalHandled || entry.state === 'closed' || entry.state === 'failed') {
    if (entry?.pendingRemoteCandidates) entry.pendingRemoteCandidates.length = 0;
    return 0;
  }

  entry.remoteDescriptionSet = true;
  const queued = entry.pendingRemoteCandidates.splice(0);
  let applied = 0;

  for (const candidateObj of queued) {
    if (entry.terminalHandled || entry.state === 'closed' || entry.state === 'failed') {
      break;
    }
    try {
      await entry.pc.addIceCandidate(candidateObj);
      applied += 1;
    } catch (err) {
      logger.warn({ routingSessionId, err: err?.message }, 'Failed to apply buffered remote ICE candidate');
    }
  }

  return applied;
};

/**
 * Generate a WebRTC offer as the initiator.
 * Creates a DataChannel with the standard label before creating the offer.
 *
 * @param {string} routingSessionId
 * @returns {Promise<string>} Local SDP offer string
 */
export const createOffer = async (routingSessionId) => {
  const entry = peerRegistry.get(routingSessionId);
  if (!entry) throw Object.assign(new Error('Peer not found'), { code: 'PEER_NOT_FOUND' });

  // Set single terminal ICE connection timeout (no in-place ICE restart in node-datachannel)
  entry.iceTimer = setTimeout(() => {
    logger.warn({ routingSessionId }, 'ICE connection timeout — terminating peer cleanly');
    failPeerTerminally(routingSessionId, entry, {
      code: 'ICE_TIMEOUT',
      message: 'ICE connection timed out',
      closeReason: 'ice_timeout',
    });
  }, entry.timeouts.iceConnectionTimeoutMs);

  // Create reliable ordered DataChannel (initiator creates it)
  const dc = entry.pc.createDataChannel(DC_LABEL, {
    ordered: true,
  });
  setupDataChannel(routingSessionId, entry, dc, entry.callbacks);

  const offer = await entry.pc.createOffer();
  await entry.pc.setLocalDescription(offer);

  entry.state = 'connecting';
  logger.info({ routingSessionId }, 'Backend SDP offer created');

  return offer.sdp;
};

/**
 * Set a remote SDP answer (initiator receives this from the responder).
 * Flushes any remote ICE candidates buffered prior to SDP answer arrival.
 *
 * @param {string} routingSessionId
 * @param {string} sdp Remote SDP answer
 */
export const setRemoteAnswer = async (routingSessionId, sdp) => {
  const entry = peerRegistry.get(routingSessionId);
  if (!entry) throw Object.assign(new Error('Peer not found'), { code: 'PEER_NOT_FOUND' });
  await entry.pc.setRemoteDescription({ type: 'answer', sdp });
  await flushPendingRemoteCandidates(routingSessionId, entry);
  logger.info({ routingSessionId }, 'Remote SDP answer applied');
};

/**
 * Set a remote SDP offer (responder role — backend receives an offer).
 * Creates a local SDP answer in response and flushes buffered ICE candidates.
 *
 * @param {string} routingSessionId
 * @param {string} sdp Remote SDP offer
 * @returns {Promise<string>} Local SDP answer string
 */
export const setRemoteOffer = async (routingSessionId, sdp) => {
  const entry = peerRegistry.get(routingSessionId);
  if (!entry) throw Object.assign(new Error('Peer not found'), { code: 'PEER_NOT_FOUND' });

  await entry.pc.setRemoteDescription({ type: 'offer', sdp });
  await flushPendingRemoteCandidates(routingSessionId, entry);

  // Set ICE connection timeout
  entry.iceTimer = setTimeout(() => {
    logger.warn({ routingSessionId }, 'ICE connection timeout (responder) — terminating peer cleanly');
    failPeerTerminally(routingSessionId, entry, {
      code: 'ICE_TIMEOUT',
      message: 'ICE connection timed out',
      closeReason: 'ice_timeout',
    });
  }, entry.timeouts.iceConnectionTimeoutMs);

  const answer = await entry.pc.createAnswer();
  await entry.pc.setLocalDescription(answer);

  entry.state = 'connecting';
  logger.info({ routingSessionId }, 'Backend SDP answer created (responder)');
  return answer.sdp;
};

/**
 * Validate, buffer (before remote description), or immediately apply a remote ICE candidate.
 *
 * @param {string} routingSessionId
 * @param {string|object} candidate ICE candidate string or object
 * @param {string} mid Media stream ID
 * @returns {Promise<{ accepted: boolean, queued: boolean, reason?: string }>}
 */
export const addRemoteIceCandidate = async (routingSessionId, candidate, mid = '0') => {
  const entry = peerRegistry.get(routingSessionId);
  if (!entry || entry.terminalHandled || entry.state === 'closed' || entry.state === 'failed') {
    return { accepted: false, queued: false, reason: 'peer_unavailable' };
  }

  const parsed = parseAndValidateRemoteCandidate(routingSessionId, candidate, mid);
  if (!parsed.valid) {
    logger.warn({ routingSessionId, reason: parsed.reason }, 'Rejected malformed remote ICE candidate');
    return { accepted: false, queued: false, reason: parsed.reason };
  }

  if (!entry.remoteDescriptionSet) {
    if (entry.pendingRemoteCandidates.length >= MAX_PENDING_ICE_CANDIDATES) {
      logger.warn({ routingSessionId, limit: MAX_PENDING_ICE_CANDIDATES }, 'Remote ICE candidate buffer full — dropping candidate');
      return { accepted: false, queued: false, reason: 'buffer_full' };
    }
    entry.pendingRemoteCandidates.push(parsed.candidateObj);
    return { accepted: true, queued: true };
  }

  try {
    await entry.pc.addIceCandidate(parsed.candidateObj);
    return { accepted: true, queued: false };
  } catch (err) {
    logger.warn({ routingSessionId, err: err?.message }, 'Failed to add remote ICE candidate');
    return { accepted: false, queued: false, reason: 'apply_failed' };
  }
};

// =====================================================================
// DataChannel messaging
// =====================================================================

/**
 * Send a typed message through the DataChannel.
 * Enforces the protocol envelope and idempotency.
 *
 * @param {string} routingSessionId
 * @param {string} type  Message type
 * @param {object} payload  Type-specific data
 * @returns {Promise<string>} The sent msgId (for ack tracking)
 */
export const sendMessage = async (routingSessionId, type, payload = {}) => {
  const entry = peerRegistry.get(routingSessionId);
  if (!entry) throw Object.assign(new Error('Peer not found'), { code: 'PEER_NOT_FOUND' });
  if (!entry.dc || entry.state !== 'open') {
    throw Object.assign(new Error('DataChannel is not open'), { code: 'DC_NOT_OPEN' });
  }

  const msg = buildMessage(routingSessionId, type, payload);
  const raw = JSON.stringify(msg);

  if (raw.length <= WEBRTC_CHUNK_SIZE_CHARS) {
    entry.dc.send(raw);
  } else {
    const total = Math.ceil(raw.length / WEBRTC_CHUNK_SIZE_CHARS);
    if (total > MAX_WEBRTC_CHUNKS) {
      throw Object.assign(new Error('DataChannel message exceeds maximum chunk limit'), { code: 'DC_PAYLOAD_TOO_LARGE' });
    }
    for (let index = 0; index < total; index += 1) {
      const slice = raw.slice(index * WEBRTC_CHUNK_SIZE_CHARS, (index + 1) * WEBRTC_CHUNK_SIZE_CHARS);
      const chunkMsg = buildMessage(routingSessionId, 'chunk', {
        groupId: msg.msgId,
        index,
        total,
        data: slice,
      });
      entry.dc.send(JSON.stringify(chunkMsg));
      markMessageSeen(routingSessionId, chunkMsg.msgId);
    }
  }
  entry.lastMessageAt = new Date();
  resetIdleTimer(routingSessionId, entry, entry.callbacks);
  markMessageSeen(routingSessionId, msg.msgId);

  logger.debug({ routingSessionId, type, msgId: msg.msgId }, 'DataChannel message sent');
  return msg.msgId;
};

// =====================================================================
// Peer cleanup
// =====================================================================

/**
 * Close and clean up a backend peer.
 *
 * @param {string} routingSessionId
 * @param {string} reason  Close reason for logging
 */
export const closePeer = (routingSessionId, reason = 'normal') => {
  const entry = peerRegistry.get(routingSessionId);
  if (!entry) return;

  entry.terminalHandled = true;
  clearPeerTimers(entry);
  detachPeerHandlers(entry);
  entry.pendingRemoteCandidates.length = 0;
  entry.inboundChunks?.clear();
  entry.remoteDescriptionSet = false;

  try { entry.dc?.close(); } catch (_) {}
  try { entry.pc?.close(); } catch (_) {}

  if (entry.state !== 'failed') {
    entry.state = 'closed';
  }
  peerRegistry.delete(routingSessionId);
  seenMessages.delete(routingSessionId);

  logger.info({ routingSessionId, reason }, 'Backend WebRTC peer closed');
};

/**
 * Close all active backend peers (for graceful shutdown).
 */
export const closeAllPeers = () => {
  for (const id of peerRegistry.keys()) {
    closePeer(id, 'server_shutdown');
  }
};

// =====================================================================
// Diagnostic helpers (no raw SDP, no credentials)
// =====================================================================

/**
 * Return sanitized diagnostics for a peer (safe to log/store).
 * Does NOT include raw SDP, ICE credentials, or TURN passwords.
 *
 * @param {string} routingSessionId
 * @returns {object|null}
 */
export const getPeerDiagnostics = (routingSessionId) => {
  const entry = peerRegistry.get(routingSessionId);
  if (!entry) return null;

  return {
    routingSessionId,
    state: entry.state,
    iceRestartCount: entry.iceRestartCount,
    remoteDescriptionSet: entry.remoteDescriptionSet,
    pendingRemoteCandidates: entry.pendingRemoteCandidates.length,
    createdAt: entry.createdAt,
    connectedAt: entry.connectedAt,
    openAt: entry.openAt,
    lastMessageAt: entry.lastMessageAt,
    seenMessageCount: seenMessages.get(routingSessionId)?.size ?? 0,
  };
};

/**
 * Check if a peer exists and is in the given state.
 */
export const isPeerInState = (routingSessionId, ...states) => {
  const entry = peerRegistry.get(routingSessionId);
  if (!entry) return false;
  return states.includes(entry.state);
};

export const getPeerCandidatePair = (routingSessionId) => {
  const entry = peerRegistry.get(routingSessionId);
  if (!entry?.nativePc || typeof entry.nativePc.getSelectedCandidatePair !== 'function') {
    return null;
  }
  try {
    const pair = entry.nativePc.getSelectedCandidatePair();
    if (!pair) return null;
    return {
      localType: pair.local?.type || 'unknown',
      remoteType: pair.remote?.type || 'unknown',
      rttMs: typeof entry.nativePc.rtt === 'function' ? entry.nativePc.rtt() : null,
      bytesSent: typeof entry.nativePc.bytesSent === 'function' ? entry.nativePc.bytesSent() : null,
      bytesReceived: typeof entry.nativePc.bytesReceived === 'function' ? entry.nativePc.bytesReceived() : null,
    };
  } catch {
    return null;
  }
};

/**
 * Return count of active peers.
 */
export const activePeerCount = () => peerRegistry.size;

export default {
  createPeer,
  createOffer,
  setRemoteAnswer,
  setRemoteOffer,
  addRemoteIceCandidate,
  sendMessage,
  buildMessage,
  parseMessage,
  isDuplicateMessage,
  closePeer,
  closeAllPeers,
  getPeerDiagnostics,
  isPeerInState,
  activePeerCount,
};
