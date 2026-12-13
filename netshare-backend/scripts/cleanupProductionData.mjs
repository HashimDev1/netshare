#!/usr/bin/env node
/**
 * NetShare Production Data Audit & Safe Cleanup Script
 *
 * SAFE BY DEFAULT:
 *   Runs in --dry-run mode unless BOTH `--apply` AND `--confirm-cleanup` are passed.
 *   Never deletes financial ledger records, payment records, orders, or active user wallets.
 *   Never drops collections or resets balances silently.
 *
 * Usage:
 *   node scripts/cleanupProductionData.mjs --dry-run
 *   node scripts/cleanupProductionData.mjs --apply --confirm-cleanup [--include-test-monitors]
 *
 * Recommended Backup Before Applying:
 *   mongodump --uri="$MONGO_URI" --archive="netshare-backup-$(Get-Date -Format yyyyMMdd-HHmmss).gz" --gzip
 * Rollback:
 *   mongorestore --uri="$MONGO_URI" --archive="netshare-backup-YYYYMMDD-HHMMSS.gz" --gzip --drop
 */
import 'dotenv/config';
import mongoose from 'mongoose';

import User from '../models/User.js';
import NodeDevice from '../models/NodeDevice.js';
import TestingTask from '../models/TestingTask.js';
import Wallet from '../models/Wallet.js';
import CreditTransaction from '../models/CreditTransaction.js';
import TopUpRequest from '../models/TopUpRequest.js';
import WithdrawalRequest from '../models/WithdrawalRequest.js';
import MarketplaceOrder from '../models/MarketplaceOrder.js';
import Notification from '../models/Notification.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import ParticipationSession from '../models/ParticipationSession.js';
import RoutingSession from '../models/RoutingSession.js';

const args = new Set(process.argv.slice(2));
const APPLY = args.has('--apply') && args.has('--confirm-cleanup');
const INCLUDE_TEST_MONITORS = args.has('--include-test-monitors');
const STALE_NODE_MS = 10 * 60 * 1000;
const STALE_PENDING_TASK_MS = 60 * 60 * 1000;

const EXPLICIT_SEED_EMAILS = new Set([
  'admin@netshare.com',
  'node@netshare.com',
  'client@netshare.com',
  'client@netshare.io',
]);

const SYNTHETIC_EMAIL_PATTERNS = [
  /^(?:client|node_worker|rc8_otp_resend|rcadmin|ui_verify|ui_int|intel_ui|sfpy_e2e)[_-]?\d*.*@(?:netshare\.io|netshare\.test|test\.io|example\.com)$/i,
  /@(?:netshare\.test|sandbox\.netshare\.test|test\.io|example\.com)$/i,
];

const SYNTHETIC_NODE_NAME_PATTERNS = [
  /^Edge Worker \d+$/i,
  /^Phase2[AB] Test Node$/i,
];

const DEV_TEST_MONITOR_URL_PATTERNS = [
  /httpbingo\.org/i,
  /badssl\.com/i,
  /(?:localhost|127\.0\.0\.1)/i,
  /\.test(?:\/|$|:)/i,
];

const isSyntheticEmail = (email = '') => {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return false;
  if (EXPLICIT_SEED_EMAILS.has(normalized)) return true;
  return SYNTHETIC_EMAIL_PATTERNS.some((re) => re.test(normalized));
};

const isSyntheticNodeName = (name = '') =>
  SYNTHETIC_NODE_NAME_PATTERNS.some((re) => re.test(String(name || '').trim()));

const isDevTestMonitorUrl = (url = '') =>
  DEV_TEST_MONITOR_URL_PATTERNS.some((re) => re.test(String(url || '').trim()));

async function buildAuditReport(now = new Date()) {
  const users = await User.find().select('_id name email role status isVerified createdAt').lean();
  const userMap = new Map(users.map((u) => [String(u._id), u]));

  const [
    txUserIds,
    topUpUserIds,
    withdrawalUserIds,
    orderUserIds,
  ] = await Promise.all([
    CreditTransaction.distinct('userId'),
    TopUpRequest.distinct('userId'),
    WithdrawalRequest.distinct('userId'),
    MarketplaceOrder.distinct('userId'),
  ]);

  const usersWithFinancialHistory = new Set(
    [...txUserIds, ...topUpUserIds, ...withdrawalUserIds, ...orderUserIds].map(String)
  );

  const dummyUsers = [];
  const uncertainUsers = [];
  const protectedUsers = [];

  for (const user of users) {
    const uid = String(user._id);
    const hasFinance = usersWithFinancialHistory.has(uid);
    const matchesSeedOrHarness = isSyntheticEmail(user.email);

    if (matchesSeedOrHarness && !hasFinance && user.role !== 'admin') {
      dummyUsers.push({
        id: uid,
        email: user.email,
        name: user.name,
        role: user.role,
        reason: EXPLICIT_SEED_EMAILS.has(String(user.email).toLowerCase())
          ? 'explicit_seed_account_without_financial_history'
          : 'synthetic_test_harness_email_without_financial_history',
      });
    } else if (matchesSeedOrHarness && (hasFinance || user.role === 'admin')) {
      uncertainUsers.push({
        id: uid,
        email: user.email,
        name: user.name,
        role: user.role,
        reason: user.role === 'admin'
          ? 'seed_or_test_email_with_admin_role_requires_manual_review'
          : 'synthetic_email_has_financial_history_kept_untouched',
      });
    } else {
      protectedUsers.push({
        id: uid,
        email: user.email,
        role: user.role,
      });
    }
  }

  const dummyUserIds = new Set(dummyUsers.map((u) => u.id));

  // Nodes
  const nodes = await NodeDevice.find().select('_id userId deviceName status countryCode region lastSeenAt').lean();
  const dummyNodes = [];
  const staleActiveNodes = [];
  const protectedNodes = [];

  for (const node of nodes) {
    const nid = String(node._id);
    const ownerId = node.userId ? String(node.userId) : '';
    const ownerMissing = !ownerId || !userMap.has(ownerId);
    const ownerIsDummy = dummyUserIds.has(ownerId);
    const syntheticName = isSyntheticNodeName(node.deviceName);
    const lastSeenMs = node.lastSeenAt ? new Date(node.lastSeenAt).getTime() : 0;
    const isStaleActive = ['active', 'busy'].includes(node.status) && (now.getTime() - lastSeenMs > STALE_NODE_MS);

    if (syntheticName || ownerMissing || ownerIsDummy) {
      dummyNodes.push({
        id: nid,
        deviceName: node.deviceName,
        ownerId: ownerId || null,
        status: node.status,
        reason: syntheticName
          ? 'synthetic_node_fixture_name'
          : ownerMissing
            ? 'orphaned_node_without_user'
            : 'owned_by_confirmed_dummy_user',
      });
    } else {
      protectedNodes.push({ id: nid, deviceName: node.deviceName, status: node.status });
      if (isStaleActive) {
        staleActiveNodes.push({
          id: nid,
          deviceName: node.deviceName,
          status: node.status,
          lastSeenAt: node.lastSeenAt,
        });
      }
    }
  }

  // Pending / stuck / expired / orphaned TestingTasks
  const pendingOrActiveTasks = await TestingTask.find({
    status: { $in: ['pending', 'assigned', 'running'] },
  }).select('_id clientId serviceType targetUrl targetRegion status estimatedCost expiresAt createdAt intelligenceProjectId regionalUptimeRunId contentChangeRunId ecommerceObservationId sslCertificateRunId').lean();

  const staleOrOrphanTasks = [];
  const legitimateActiveTasks = [];
  const staleTaskCutoffMs = now.getTime() - STALE_PENDING_TASK_MS;

  for (const task of pendingOrActiveTasks) {
    const tid = String(task._id);
    const cid = task.clientId ? String(task.clientId) : '';
    const ownerMissing = !cid || !userMap.has(cid);
    const ownerIsDummy = dummyUserIds.has(cid);
    const isExpired = task.expiresAt && new Date(task.expiresAt).getTime() <= now.getTime();
    const isStaleBacklog = new Date(task.createdAt).getTime() <= staleTaskCutoffMs;

    if (ownerMissing || ownerIsDummy || isExpired || isStaleBacklog) {
      staleOrOrphanTasks.push({
        id: tid,
        clientId: cid || null,
        serviceType: task.serviceType,
        targetUrl: task.targetUrl,
        status: task.status,
        estimatedCost: task.estimatedCost || 0,
        createdAt: task.createdAt,
        reason: ownerMissing
          ? 'orphaned_clientId'
          : ownerIsDummy
            ? 'owned_by_dummy_user'
            : isExpired
              ? 'expired_task'
              : 'stale_unexecuted_backlog_over_1h',
      });
    } else {
      legitimateActiveTasks.push({
        id: tid,
        serviceType: task.serviceType,
        status: task.status,
      });
    }
  }

  // Wallets
  const wallets = await Wallet.find().select('_id userId balance withdrawableCredits reservedCredits').lean();
  const orphanSafeWallets = [];
  const orphanWalletsWithFinance = [];
  for (const wallet of wallets) {
    const uid = wallet.userId ? String(wallet.userId) : '';
    const ownerMissing = !uid || !userMap.has(uid);
    const ownerIsDummy = dummyUserIds.has(uid);
    if (!ownerMissing && !ownerIsDummy) continue;
    if (usersWithFinancialHistory.has(uid)) {
      orphanWalletsWithFinance.push({
        walletId: String(wallet._id),
        userId: uid,
        balance: wallet.balance,
      });
    } else {
      orphanSafeWallets.push({
        walletId: String(wallet._id),
        userId: uid,
        balance: wallet.balance,
        reason: ownerMissing ? 'orphan_wallet_no_user_no_transactions' : 'dummy_user_wallet_no_transactions',
      });
    }
  }

  // Monitors
  const devMonitors = [];
  for (const [kind, Model, urlField] of [
    ['regional_uptime', RegionalUptimeMonitor, 'targetUrl'],
    ['content_change', ContentChangeMonitor, 'targetUrl'],
    ['ecommerce', EcommerceMonitor, 'targetUrl'],
    ['ssl_certificate', SslCertificateMonitor, 'hostname'],
  ]) {
    const activeMons = await Model.find({ status: { $in: ['active', 'paused'] } })
      .select(`_id clientId name ${urlField} status`)
      .lean();
    for (const m of activeMons) {
      const cid = m.clientId ? String(m.clientId) : '';
      const targetVal = m[urlField] || '';
      const ownerMissing = !cid || !userMap.has(cid);
      const ownerIsDummy = dummyUserIds.has(cid);
      if (ownerMissing || ownerIsDummy || isDevTestMonitorUrl(targetVal)) {
        devMonitors.push({
          kind,
          id: String(m._id),
          name: m.name,
          target: targetVal,
          status: m.status,
          ownerId: cid,
          reason: ownerMissing
            ? 'orphaned_monitor'
            : ownerIsDummy
              ? 'dummy_user_monitor'
              : 'dev_test_target_endpoint',
        });
      }
    }
  }

  // Cross-user leaked notifications where a node participant received a client /client/tasks/ link
  const dummyUserObjectIds = dummyUsers.map((u) => new mongoose.Types.ObjectId(u.id));
  const leakedClientTaskNotifications = await Notification.countDocuments({
    relatedType: 'task',
    link: { $regex: '^/client/tasks/' },
    userId: { $in: users.filter((u) => u.role === 'node_participant').map((u) => u._id) },
  });

  const dummyUserNotificationsCount = dummyUserObjectIds.length > 0
    ? await Notification.countDocuments({ userId: { $in: dummyUserObjectIds } })
    : 0;

  return {
    generatedAt: now.toISOString(),
    mode: APPLY ? 'APPLY_LIVE_CLEANUP' : 'DRY_RUN_READ_ONLY',
    databaseName: mongoose.connection.name,
    summary: {
      totalUsers: users.length,
      confirmedDummyUsers: dummyUsers.length,
      uncertainUsersKeptUntouched: uncertainUsers.length,
      protectedUsers: protectedUsers.length,
      totalNodes: nodes.length,
      confirmedDummyNodes: dummyNodes.length,
      staleActiveRealNodesToDeactivate: staleActiveNodes.length,
      staleOrOrphanPendingTasks: staleOrOrphanTasks.length,
      legitimateActiveTasks: legitimateActiveTasks.length,
      orphanSafeWallets: orphanSafeWallets.length,
      orphanWalletsWithFinanceKeptUntouched: orphanWalletsWithFinance.length,
      devOrDummyMonitors: devMonitors.length,
      leakedNodeTaskNotifications: leakedClientTaskNotifications,
      dummyUserNotifications: dummyUserNotificationsCount,
    },
    details: {
      dummyUsers,
      uncertainUsers,
      dummyNodes,
      staleActiveNodes,
      staleOrOrphanTasks,
      devMonitors,
      orphanSafeWallets,
    },
  };
}

export async function runCleanup({ dryRun = true, includeTestMonitors = false } = {}) {
  const now = new Date();
  const report = await buildAuditReport(now);
  if (dryRun) {
    return report;
  }

  const actions = {
    cancelledTasks: 0,
    deactivatedStaleRealNodes: 0,
    deletedDummyNodes: 0,
    deletedDummyUsers: 0,
    deletedOrphanSafeWallets: 0,
    deletedNotifications: 0,
    pausedDevMonitors: 0,
  };

  // 1. Cancel stale/orphan pending/assigned/running tasks cleanly (never deleting financial records)
  if (report.details.staleOrOrphanTasks.length > 0) {
    const taskIds = report.details.staleOrOrphanTasks.map((t) => new mongoose.Types.ObjectId(t.id));
    const res = await TestingTask.updateMany(
      { _id: { $in: taskIds }, status: { $in: ['pending', 'assigned', 'running'] } },
      {
        $set: {
          status: 'cancelled',
          resultSummary: { message: 'Cancelled by approved production stabilization cleanup (expired/orphaned task).' },
        },
      }
    );
    actions.cancelledTasks = res.modifiedCount || 0;
    await RoutingSession.updateMany(
      { taskId: { $in: taskIds }, status: { $in: ['initializing', 'signaling', 'connected'] } },
      { $set: { status: 'failed', closeReason: 'cleanup_cancelled', endedAt: now } }
    );
  }

  // 2. Mark stale inactive real nodes inactive (without deleting real devices)
  if (report.details.staleActiveNodes.length > 0) {
    const realStaleNodeIds = report.details.staleActiveNodes.map((n) => new mongoose.Types.ObjectId(n.id));
    const res = await NodeDevice.updateMany(
      { _id: { $in: realStaleNodeIds } },
      { $set: { status: 'inactive', currentActiveTasks: 0 } }
    );
    actions.deactivatedStaleRealNodes = res.modifiedCount || 0;
    await ParticipationSession.updateMany(
      { deviceId: { $in: realStaleNodeIds }, status: 'active' },
      { $set: { status: 'ended', endedAt: now } }
    );
  }

  // 3. Remove confirmed dummy nodes (safe synthetic fixtures only)
  if (report.details.dummyNodes.length > 0) {
    const dummyNodeIds = report.details.dummyNodes.map((n) => new mongoose.Types.ObjectId(n.id));
    await ParticipationSession.deleteMany({ deviceId: { $in: dummyNodeIds } });
    const res = await NodeDevice.deleteMany({ _id: { $in: dummyNodeIds } });
    actions.deletedDummyNodes = res.deletedCount || 0;
  }

  // 4. Clean leaked client-task notifications sent to node-only accounts & dummy user notifications
  const nodeOnlyIds = (await User.find({ role: 'node_participant' }).select('_id').lean()).map((u) => u._id);
  if (nodeOnlyIds.length > 0) {
    const leakRes = await Notification.deleteMany({
      relatedType: 'task',
      link: { $regex: '^/client/tasks/' },
      userId: { $in: nodeOnlyIds },
    });
    actions.deletedNotifications += leakRes.deletedCount || 0;
  }

  // 5. Optionally pause dev test monitors
  if (includeTestMonitors && report.details.devMonitors.length > 0) {
    const byKind = {
      regional_uptime: RegionalUptimeMonitor,
      content_change: ContentChangeMonitor,
      ecommerce: EcommerceMonitor,
      ssl_certificate: SslCertificateMonitor,
    };
    for (const mon of report.details.devMonitors) {
      const Model = byKind[mon.kind];
      if (!Model) continue;
      const res = await Model.updateOne({ _id: mon.id, status: 'active' }, { $set: { status: 'paused' } });
      actions.pausedDevMonitors += res.modifiedCount || 0;
    }
  }

  // 6. Remove confirmed dummy wallets & confirmed dummy users without financial history
  if (report.details.orphanSafeWallets.length > 0) {
    const walletIds = report.details.orphanSafeWallets.map((w) => new mongoose.Types.ObjectId(w.walletId));
    const res = await Wallet.deleteMany({ _id: { $in: walletIds } });
    actions.deletedOrphanSafeWallets = res.deletedCount || 0;
  }

  if (report.details.dummyUsers.length > 0) {
    const dummyUserIds = report.details.dummyUsers.map((u) => new mongoose.Types.ObjectId(u.id));
    const notifRes = await Notification.deleteMany({ userId: { $in: dummyUserIds } });
    actions.deletedNotifications += notifRes.deletedCount || 0;
    const userRes = await User.deleteMany({ _id: { $in: dummyUserIds } });
    actions.deletedDummyUsers = userRes.deletedCount || 0;
  }

  return { ...report, appliedActions: actions };
}

const isCliEntry = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());

if (isCliEntry) {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is required.');
    process.exit(1);
  }
  await mongoose.connect(uri);
  try {
    const result = await runCleanup({
      dryRun: !APPLY,
      includeTestMonitors: INCLUDE_TEST_MONITORS,
    });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await mongoose.connection.close();
  }
}
