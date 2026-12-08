package com.example.netshare_node_app

import org.junit.Assert.*
import org.junit.Test

class NodeAgentStatePolicyTest {
    @Test
    fun buildsConsistentNetworkSignatures() {
        val wifi = NodeAgentStatePolicy.buildNetworkSignature("WiFi", externalVpnActive = false, isValidated = true)
        val cell = NodeAgentStatePolicy.buildNetworkSignature("Cellular", externalVpnActive = false, isValidated = true)
        val wifiWithVpn = NodeAgentStatePolicy.buildNetworkSignature("WiFi", externalVpnActive = true, isValidated = true)

        assertEquals("wifi|vpn=false|valid=true", wifi)
        assertNotEquals(wifi, cell)
        assertNotEquals(wifi, wifiWithVpn)
    }

    @Test
    fun ignoresInitialBaselineAndDetectsRealNetworkTransitions() {
        val baseline = NodeAgentStatePolicy.buildNetworkSignature("wifi", false, true)
        assertFalse(NodeAgentStatePolicy.shouldNotifyNetworkTransition(null, baseline))
        assertFalse(NodeAgentStatePolicy.shouldNotifyNetworkTransition(baseline, baseline))

        val switchedToCellular = NodeAgentStatePolicy.buildNetworkSignature("cellular", false, true)
        assertTrue(NodeAgentStatePolicy.shouldNotifyNetworkTransition(baseline, switchedToCellular))

        val enabledExternalVpn = NodeAgentStatePolicy.buildNetworkSignature("wifi", true, true)
        assertTrue(NodeAgentStatePolicy.shouldNotifyNetworkTransition(baseline, enabledExternalVpn))
    }

    @Test
    fun detectsOrphanedSystemRestartsWhenParticipationNotDesired() {
        assertTrue(NodeAgentStatePolicy.shouldStopOrphanedRestart(hasIntent = false, desiredRunning = false))
        assertFalse(NodeAgentStatePolicy.shouldStopOrphanedRestart(hasIntent = false, desiredRunning = true))
        assertFalse(NodeAgentStatePolicy.shouldStopOrphanedRestart(hasIntent = true, desiredRunning = false))
    }

    @Test
    fun identifiesOemRomsRequiringManualBatteryGuidance() {
        assertTrue(NodeAgentStatePolicy.requiresOemBatteryGuidance("OPPO"))
        assertTrue(NodeAgentStatePolicy.requiresOemBatteryGuidance("OnePlus"))
        assertTrue(NodeAgentStatePolicy.requiresOemBatteryGuidance("realme"))
        assertFalse(NodeAgentStatePolicy.requiresOemBatteryGuidance("Google"))
    }

    @Test
    fun detectsExternalVpnOwnershipAndRefusesInternalTunAcquisition() {
        assertEquals(
            NodeAgentStatePolicy.VpnOwnership.EXTERNAL_VPN,
            NodeAgentStatePolicy.detectVpnOwnership(
                ownTunActive = false,
                vpnNetworkCount = 1,
                activeNetworkHasVpnTransport = true,
                activeLinkIsOwnTun = false
            )
        )
        assertEquals(
            NodeAgentStatePolicy.VpnOwnership.EXTERNAL_VPN,
            NodeAgentStatePolicy.detectVpnOwnership(
                ownTunActive = true,
                vpnNetworkCount = 2,
                activeNetworkHasVpnTransport = true,
                activeLinkIsOwnTun = false
            )
        )
        assertEquals(
            NodeAgentStatePolicy.VpnOwnership.NETSHARE_TUN,
            NodeAgentStatePolicy.detectVpnOwnership(
                ownTunActive = true,
                vpnNetworkCount = 1,
                activeNetworkHasVpnTransport = false,
                activeLinkIsOwnTun = false
            )
        )
        assertEquals(
            NodeAgentStatePolicy.VpnOwnership.NONE,
            NodeAgentStatePolicy.detectVpnOwnership(
                ownTunActive = false,
                vpnNetworkCount = 0,
                activeNetworkHasVpnTransport = false,
                activeLinkIsOwnTun = false
            )
        )

        assertFalse(NodeAgentStatePolicy.canAcquireInternalVpn(externalVpnActive = true, isConnected = true))
        assertFalse(NodeAgentStatePolicy.canAcquireInternalVpn(externalVpnActive = false, isConnected = false))
        assertTrue(NodeAgentStatePolicy.canAcquireInternalVpn(externalVpnActive = false, isConnected = true))
    }

    @Test
    fun resolvesAuthoritativeExecutionModesForDirectExternalVpnAndOffline() {
        assertEquals(
            NodeAgentStatePolicy.ExecutionMode.UNAVAILABLE,
            NodeAgentStatePolicy.resolveExecutionMode(
                isConnected = false,
                externalVpnActive = true,
                ownTunActive = false,
                isValidated = false
            )
        )
        assertEquals(
            NodeAgentStatePolicy.ExecutionMode.EXTERNAL_VPN_PASSTHROUGH,
            NodeAgentStatePolicy.resolveExecutionMode(
                isConnected = true,
                externalVpnActive = true,
                ownTunActive = true,
                isValidated = true
            )
        )
        assertEquals(
            NodeAgentStatePolicy.ExecutionMode.NETSHARE_MANAGED_VPN,
            NodeAgentStatePolicy.resolveExecutionMode(
                isConnected = true,
                externalVpnActive = false,
                ownTunActive = true,
                isValidated = true
            )
        )
        assertEquals(
            NodeAgentStatePolicy.ExecutionMode.VERIFYING,
            NodeAgentStatePolicy.resolveExecutionMode(
                isConnected = true,
                externalVpnActive = false,
                ownTunActive = false,
                isValidated = false
            )
        )
        assertEquals(
            NodeAgentStatePolicy.ExecutionMode.DIRECT,
            NodeAgentStatePolicy.resolveExecutionMode(
                isConnected = true,
                externalVpnActive = false,
                ownTunActive = false,
                isValidated = true
            )
        )
    }
}
