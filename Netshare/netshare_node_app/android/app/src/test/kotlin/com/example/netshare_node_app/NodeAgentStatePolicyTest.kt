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
}
