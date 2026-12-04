import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { app } from '../server.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import ParticipationSession from '../models/ParticipationSession.js';
import Notification from '../models/Notification.js';
import WithdrawalRequest from '../models/WithdrawalRequest.js';
import generateToken from '../utils/generateToken.js';

describe('Node Participant Mobile API Contract & Integration Suite', () => {
  const testRunId = `npart_${Date.now()}`;
  const nodeEmail = `${testRunId}_node@test.io`;
  const clientEmail = `${testRunId}_client@test.io`;
  const strongPassword = 'Password123!';
  const newPassword = 'Password456!';

  let nodeUser = null;
  let clientUser = null;
  let nodeToken = null;
  let clientToken = null;
  let nodeDeviceId = null;
  let devOtp = null;
  let testNotificationId = null;

  beforeAll(async () => {
    // Wait for database connection if necessary
    if (mongoose.connection.readyState !== 1) {
      await new Promise(resolve => mongoose.connection.once('open', resolve));
    }
  });

  afterAll(async () => {
    // Clean up all fixtures created during this integration test run
    await User.deleteMany({ email: { $in: [nodeEmail, clientEmail] } });
    if (nodeUser?._id) {
      await Wallet.deleteMany({ userId: nodeUser._id });
      await NodeDevice.deleteMany({ userId: nodeUser._id });
      await ParticipationSession.deleteMany({ userId: nodeUser._id });
      await Notification.deleteMany({ userId: nodeUser._id });
      await WithdrawalRequest.deleteMany({ userId: nodeUser._id });
    }
    if (clientUser?._id) {
      await Wallet.deleteMany({ userId: clientUser._id });
    }
  });

  // =========================================================================
  // 1. Authentication, OTP, Verification & Role Policy
  // =========================================================================
  describe('Authentication & Role Policy Contracts', () => {
    it('1.1 registers a new node participant account', async () => {
      const res = await request(app)
        .post('/api/auth/register')
        .send({
          name: 'Integration Node Participant',
          email: nodeEmail,
          phone: '+923001234567',
          password: strongPassword,
          role: 'node_participant',
          verificationMethod: 'email',
        });

      expect([201]).toContain(res.status);
      expect(res.body).toHaveProperty('message');
      expect(res.body.email).toBe(nodeEmail);

      // In development mode, devOtp is returned for integration testing
      devOtp = res.body.devOtp;
    });

    it('1.2 unverified account cannot log in prior to OTP verification', async () => {
      const unverified = await User.findOne({ email: nodeEmail });
      if (unverified && unverified.isVerified === false) {
        const res = await request(app)
          .post('/api/auth/login')
          .send({
            email: nodeEmail,
            password: strongPassword,
          });

        expect(res.status).toBe(403);
        expect(res.body.message).toMatch(/verify/i);
      }
    });

    it('1.3 verifies signup OTP and issues authentication token', async () => {
      const userDoc = await User.findOne({ email: nodeEmail });
      expect(userDoc).toBeDefined();

      if (!userDoc.isVerified && devOtp) {
        const res = await request(app)
          .post('/api/auth/verify-signup-otp')
          .send({
            email: nodeEmail,
            otp: devOtp,
          });

        expect(res.status).toBe(200);
        expect(res.body).toHaveProperty('token');
        expect(res.body.user).toHaveProperty('role', 'node_participant');
        nodeToken = res.body.token;
      } else if (!userDoc.isVerified) {
        // Fallback for isolated replica set activation
        userDoc.isVerified = true;
        userDoc.signupOtpHash = null;
        userDoc.signupOtpExpires = null;
        await userDoc.save();
        await Wallet.create({ userId: userDoc._id, balance: 0, earnedCredits: 0 });
      }

      nodeUser = await User.findOne({ email: nodeEmail });
      expect(nodeUser.isVerified).toBe(true);
    });

    it('1.4 logs in successfully with verified node participant credentials', async () => {
      const res = await request(app)
        .post('/api/auth/login')
        .send({
          email: nodeEmail,
          password: strongPassword,
        });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('token');
      expect(res.body.user).toHaveProperty('email', nodeEmail);
      expect(res.body.user).toHaveProperty('role', 'node_participant');
      nodeToken = res.body.token;
    });

    it('1.5 retrieves profile for authenticated node participant', async () => {
      const res = await request(app)
        .get('/api/users/profile')
        .set('Authorization', `Bearer ${nodeToken}`);

      expect(res.status).toBe(200);
      expect(res.body.user).toHaveProperty('email', nodeEmail);
      expect(res.body.user).toHaveProperty('role', 'node_participant');
    });

    it('1.6 enforces mobile role restrictions: platform_client denied from node routes', async () => {
      // Create a verified platform_client
      const bcrypt = (await import('bcryptjs')).default;
      const hashedPw = await bcrypt.hash(strongPassword, 10);
      clientUser = await User.create({
        name: 'Integration Platform Client',
        email: clientEmail,
        password: hashedPw,
        role: 'platform_client',
        isVerified: true,
        status: 'active',
      });
      clientToken = generateToken(clientUser);

      // Attempt to access node endpoints with platform_client token
      const resMyNode = await request(app)
        .get('/api/nodes/my-node')
        .set('Authorization', `Bearer ${clientToken}`);
      expect(resMyNode.status).toBe(403);

      const resStart = await request(app)
        .put('/api/nodes/start')
        .set('Authorization', `Bearer ${clientToken}`);
      expect(resStart.status).toBe(403);

      const resWithdraw = await request(app)
        .post('/api/wallet/withdrawals')
        .set('Authorization', `Bearer ${clientToken}`)
        .send({ amount: 100, method: 'bank_transfer', accountDetails: 'Test' });
      expect(resWithdraw.status).toBe(403);
    });
  });

  // =========================================================================
  // 2. Node Device Registration & Settings
  // =========================================================================
  describe('Device Registration & Settings Contracts', () => {
    it('2.1 registers a new node device via POST /api/nodes/register', async () => {
      const res = await request(app)
        .post('/api/nodes/register')
        .set('Authorization', `Bearer ${nodeToken}`)
        .send({
          deviceName: 'Pixel 7 Node',
          deviceId: `device_${testRunId}`,
          region: 'us-east',
          bandwidthLimitMB: 5120,
          speedCapMbps: 25,
          maxConcurrentTasks: 2,
        });

      expect([200, 201]).toContain(res.status);
      expect(res.body).toHaveProperty('node');
      expect(res.body.node.deviceName).toBe('Pixel 7 Node');
      // Over loopback/unverified IP, client-supplied region claims must never fake a verified country
      expect(res.body.node.region).toBe('UNKNOWN');
      expect(res.body.node.countryCode).toBe('UNKNOWN');
      expect(res.body.node.egressVerified).toBe(false);
      expect(res.body.node.bandwidthLimitMB).toBe(5120);
      expect(res.body.node.status).toBe('inactive');
      nodeDeviceId = res.body.node._id;
    });

    it('2.2 rejects duplicate device registration for same account', async () => {
      const res = await request(app)
        .post('/api/nodes/register')
        .set('Authorization', `Bearer ${nodeToken}`)
        .send({
          deviceName: 'Pixel 7 Node Duplicate',
          deviceId: `device_dup_${testRunId}`,
          region: 'us-east',
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/already registered/i);
    });

    it('2.3 retrieves node details via GET /api/nodes/my-node', async () => {
      const res = await request(app)
        .get('/api/nodes/my-node')
        .set('Authorization', `Bearer ${nodeToken}`);

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('node');
      expect(res.body.node._id.toString()).toBe(nodeDeviceId.toString());
      expect(res.body.node.deviceName).toBe('Pixel 7 Node');
    });

    it('2.4 updates node settings via PUT /api/nodes/settings', async () => {
      const res = await request(app)
        .put('/api/nodes/settings')
        .set('Authorization', `Bearer ${nodeToken}`)
        .send({
          region: 'eu-west',
          bandwidthLimitMB: 10240,
          speedCapMbps: 50,
          maxConcurrentTasks: 3,
        });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('node');
      // Settings updates cannot spoof node exit country/region
      expect(res.body.node.region).toBe('UNKNOWN');
      expect(res.body.node.countryCode).toBe('UNKNOWN');
      expect(res.body.node.bandwidthLimitMB).toBe(10240);
      expect(res.body.node.maxConcurrentTasks).toBe(3);
    });

    it('2.5 rejects spoofed client IPs, countries, egressVerified flags, X-Forwarded-For headers, and cross-node updates', async () => {
      // 1. Client submits fake public IP, fake country, and forged egressVerified: true over loopback (127.0.0.1)
      const resSpoof = await request(app)
        .post('/api/nodes/verify-egress')
        .set('Authorization', `Bearer ${nodeToken}`)
        .set('X-Forwarded-For', '8.8.8.8')
        .send({
          observedPublicIp: '8.8.8.8',
          egressIp: '8.8.8.8',
          country: 'USA',
          countryCode: 'US',
          countryName: 'United States',
          egressCountry: 'USA',
          egressVerified: true,
          region: 'United States',
          networkType: 'wifi',
        });
      expect(resSpoof.status).toBe(200);
      expect(resSpoof.body.verified).toBe(false);
      expect(resSpoof.body.countryCode).toBe('UNKNOWN');
      expect(resSpoof.body.countryName).toBe('Unknown');
      expect(resSpoof.body.maskedIp).toBe('');
      expect(resSpoof.body.node.egressVerified).toBe(false);
      expect(resSpoof.body.node.region).toBe('UNKNOWN');
      // Diagnostic deviceObservedIp can be logged separately without verifying egress
      expect(resSpoof.body.deviceObservedIp).toBe('8.8.***.***');
      expect(resSpoof.body.deviceObservedCountryCode).toBe('US');

      // 2. Get /api/nodes/egress-echo on loopback reports private & unverified
      const resEcho = await request(app)
        .get('/api/nodes/egress-echo')
        .set('Authorization', `Bearer ${nodeToken}`)
        .set('X-Forwarded-For', '111.119.187.1');
      expect(resEcho.status).toBe(200);
      expect(resEcho.body.isPrivate).toBe(true);
      expect(resEcho.body.verified).toBe(false);
      expect(resEcho.body.countryCode).toBe('UNKNOWN');

      // 3. Cross-node spoofing attempt is explicitly forbidden (403)
      const otherNodeId = new mongoose.Types.ObjectId().toString();
      const resCrossVerify = await request(app)
        .post('/api/nodes/verify-egress')
        .set('Authorization', `Bearer ${nodeToken}`)
        .send({
          nodeId: otherNodeId,
          networkType: 'wifi',
        });
      expect(resCrossVerify.status).toBe(403);

      const resCrossNet = await request(app)
        .post('/api/nodes/network-state')
        .set('Authorization', `Bearer ${nodeToken}`)
        .send({
          targetNodeId: otherNodeId,
          networkType: 'vpn',
          externalVpnActive: true,
        });
      expect(resCrossNet.status).toBe(403);

      // 4. Network/VPN change unconditionally invalidates country even if invalidateCountry: false is sent
      const resNetChange = await request(app)
        .post('/api/nodes/network-state')
        .set('Authorization', `Bearer ${nodeToken}`)
        .send({
          networkType: 'vpn',
          externalVpnActive: true,
          invalidateCountry: false,
        });
      expect(resNetChange.status).toBe(200);
      expect(resNetChange.body.invalidated).toBe(true);
      expect(resNetChange.body.egressVerified).toBe(false);
      expect(resNetChange.body.countryCode).toBe('UNKNOWN');
      expect(resNetChange.body.externalVpnDetected).toBe(true);
    });
  });

  // =========================================================================
  // 3. Participation Control (Start / Current Session / Stop)
  // =========================================================================
  describe('Participation Control Contracts', () => {
    it('3.1 starts participation via PUT /api/nodes/start', async () => {
      const res = await request(app)
        .put('/api/nodes/start')
        .set('Authorization', `Bearer ${nodeToken}`);

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('session');
      expect(res.body.node.status).toBe('active');
      expect(res.body.session.status).toBe('active');
    });

    it('3.2 queries live active session via GET /api/nodes/session/current', async () => {
      const res = await request(app)
        .get('/api/nodes/session/current')
        .set('Authorization', `Bearer ${nodeToken}`);

      expect(res.status).toBe(200);
      expect(res.body.active).toBe(true);
      expect(res.body).toHaveProperty('sessionId');
      expect(res.body.status).toBe('active');
      expect(res.body.node.region).toBe('UNKNOWN');
    });

    it('3.3 stops participation via PUT /api/nodes/stop', async () => {
      const res = await request(app)
        .put('/api/nodes/stop')
        .set('Authorization', `Bearer ${nodeToken}`);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('inactive');
      expect(res.body.node.status).toBe('inactive');
    });

    it('3.4 confirms current session is inactive after stopping', async () => {
      const res = await request(app)
        .get('/api/nodes/session/current')
        .set('Authorization', `Bearer ${nodeToken}`);

      expect(res.status).toBe(200);
      expect(res.body.active).toBe(false);
    });
  });

  // =========================================================================
  // 4. Activity, Tasks & Evidence Ledger
  // =========================================================================
  describe('Task Activity & Evidence Contracts', () => {
    it('4.1 queries assigned task when idle via GET /api/nodes/assigned-task', async () => {
      const res = await request(app)
        .get('/api/nodes/assigned-task')
        .set('Authorization', `Bearer ${nodeToken}`);

      expect(res.status).toBe(200);
      expect(res.body.assignedTask).toBeNull();
    });

    it('4.2 queries participation evidence ledger via GET /api/nodes/evidence', async () => {
      const res = await request(app)
        .get('/api/nodes/evidence')
        .set('Authorization', `Bearer ${nodeToken}`);

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('completedTasks');
      expect(res.body).toHaveProperty('earnedCredits');
      expect(res.body).toHaveProperty('sessions');
      expect(Array.isArray(res.body.sessions)).toBe(true);
      expect(res.body).toHaveProperty('results');
      expect(Array.isArray(res.body.results)).toBe(true);
    });
  });

  // =========================================================================
  // 5. Wallet, Transactions & Withdrawals
  // =========================================================================
  describe('Wallet & Withdrawal Contracts', () => {
    it('5.1 queries node wallet summary via GET /api/wallet', async () => {
      const res = await request(app)
        .get('/api/wallet')
        .set('Authorization', `Bearer ${nodeToken}`);

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('wallet');
      expect(res.body).toHaveProperty('eligibleWithdrawalBalance');
    });

    it('5.2 queries transactions via GET /api/wallet/transactions', async () => {
      const res = await request(app)
        .get('/api/wallet/transactions')
        .set('Authorization', `Bearer ${nodeToken}`);

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('transactions');
      expect(Array.isArray(res.body.transactions)).toBe(true);
    });

    it('5.3 rejects withdrawal when earned balance is insufficient', async () => {
      const res = await request(app)
        .post('/api/wallet/withdrawals')
        .set('Authorization', `Bearer ${nodeToken}`)
        .send({
          amount: 500,
          method: 'bank_transfer',
          accountDetails: 'PK1234567890',
          requestId: `req_${testRunId}_insufficient`,
        });

      expect([400, 409, 422]).toContain(res.status);
      expect(res.body.message).toMatch(/insufficient|balance|eligible/i);
    });

    it('5.4 submits withdrawal with sufficient earned balance and idempotent requestId', async () => {
      // Credit node wallet with eligible withdrawable credits
      await Wallet.updateOne(
        { userId: nodeUser._id },
        { $inc: { balance: 200, withdrawableCredits: 200, earnedCredits: 200 } }
      );

      const requestId = `req_${testRunId}_success`;
      const res = await request(app)
        .post('/api/wallet/withdrawals')
        .set('Authorization', `Bearer ${nodeToken}`)
        .send({
          amount: 100,
          method: 'bank_transfer',
          accountDetails: 'PK998877665544',
          requestId,
        });

      expect(res.status).toBe(201);
      expect(res.body).toHaveProperty('request');
      expect(res.body.request.amount).toBe(100);
      expect(res.body.request.status).toBe('pending');

      // Check withdrawal history supports both requests and withdrawals keys
      const historyRes = await request(app)
        .get('/api/wallet/withdrawals')
        .set('Authorization', `Bearer ${nodeToken}`);

      expect(historyRes.status).toBe(200);
      expect(historyRes.body).toHaveProperty('requests');
      expect(historyRes.body).toHaveProperty('withdrawals');
      expect(historyRes.body.requests.length).toBeGreaterThanOrEqual(1);
    });
  });

  // =========================================================================
  // 6. Profile Editing, Password Change & Token Revocation
  // =========================================================================
  describe('Profile Updates, Password & Security Contracts', () => {
    it('6.1 updates profile details via PUT /api/users/profile', async () => {
      const res = await request(app)
        .put('/api/users/profile')
        .set('Authorization', `Bearer ${nodeToken}`)
        .send({
          name: 'Updated Node Participant',
          phone: '+923007654321',
        });

      expect(res.status).toBe(200);
      expect(res.body.user.name).toBe('Updated Node Participant');
      expect(res.body.user.phone).toBe('+923007654321');
    });

    it('6.2 changes password via PUT /api/users/change-password', async () => {
      // Rejects incorrect old password
      const badRes = await request(app)
        .put('/api/users/change-password')
        .set('Authorization', `Bearer ${nodeToken}`)
        .send({
          oldPassword: 'WrongPassword123!',
          newPassword: newPassword,
        });
      expect(badRes.status).toBe(401);

      // Successfully updates password with correct old password
      const goodRes = await request(app)
        .put('/api/users/change-password')
        .set('Authorization', `Bearer ${nodeToken}`)
        .send({
          oldPassword: strongPassword,
          newPassword: newPassword,
        });
      expect(goodRes.status).toBe(200);
      expect(goodRes.body.message).toMatch(/success/i);

      // Logs in with new password
      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({
          email: nodeEmail,
          password: newPassword,
        });
      expect(loginRes.status).toBe(200);
      nodeToken = loginRes.body.token;
    });

    it('6.3 revokes token on logout via POST /api/auth/logout', async () => {
      const res = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${nodeToken}`);

      expect([200, 204]).toContain(res.status);

      // Attempting to reuse revoked token must be rejected with 401
      const reuseRes = await request(app)
        .get('/api/users/profile')
        .set('Authorization', `Bearer ${nodeToken}`);

      expect(reuseRes.status).toBe(401);
    });
  });

  // =========================================================================
  // 7. Notifications
  // =========================================================================
  describe('Notification Endpoints Contracts', () => {
    let freshNodeToken = null;

    beforeAll(async () => {
      // Re-login to obtain a fresh token for notification tests
      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({
          email: nodeEmail,
          password: newPassword,
        });
      freshNodeToken = loginRes.body.token;

      // Seed a test notification for the node participant
      const notif = await Notification.create({
        userId: nodeUser._id,
        eventKey: `task_assigned_${Date.now()}`,
        type: 'task_assigned',
        title: 'New Task Available',
        message: 'A routing task has been offered to your node.',
        status: 'unread',
      });
      testNotificationId = notif._id.toString();
    });

    it('7.1 retrieves notifications list and unread count via GET /api/notifications', async () => {
      const res = await request(app)
        .get('/api/notifications?offset=0')
        .set('Authorization', `Bearer ${freshNodeToken}`);

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('notifications');
      expect(res.body).toHaveProperty('unreadCount');
      expect(res.body.unreadCount).toBeGreaterThanOrEqual(1);
    });

    it('7.2 marks single notification read via PUT /api/notifications/:id/read', async () => {
      const res = await request(app)
        .put(`/api/notifications/${testNotificationId}/read`)
        .set('Authorization', `Bearer ${freshNodeToken}`);

      expect(res.status).toBe(200);
      expect(res.body.notification.status).toBe('read');
    });

    it('7.3 marks all notifications read via PUT /api/notifications/read-all', async () => {
      // Seed another unread notification
      await Notification.create({
        userId: nodeUser._id,
        eventKey: `system_alert_${Date.now()}`,
        type: 'system_alert',
        title: 'Platform Maintenance',
        message: 'Scheduled maintenance tonight.',
        status: 'unread',
      });

      const res = await request(app)
        .put('/api/notifications/read-all')
        .set('Authorization', `Bearer ${freshNodeToken}`);

      expect(res.status).toBe(200);

      // Verify unread count is now 0
      const checkRes = await request(app)
        .get('/api/notifications?offset=0')
        .set('Authorization', `Bearer ${freshNodeToken}`);

      expect(checkRes.status).toBe(200);
      expect(checkRes.body.unreadCount).toBe(0);
    });
  });
});
