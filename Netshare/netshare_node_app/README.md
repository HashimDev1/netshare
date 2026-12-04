# NetShare Node Participant Mobile Application (Flutter)

A dedicated, high-performance Android mobile application built for **NetShare Node Participants**. Node Participants contribute their device's internet bandwidth and execute distributed routing and validation tasks in exchange for financial compensation and platform credits.

> **Note on Role Access**: This application is strictly dedicated to **Node Participants**. Platform Clients and Administrators manage tasks, monitors, and system operations exclusively via the NetShare React Web Platform.

---

## 1. Core Architecture

The NetShare Node App connects mobile devices running Android to the distributed NetShare backend. It features native TUN-based Android VPN packet handling, WebRTC peer-to-peer data channels, distributed task execution, and encrypted telemetry reporting.

```
                           +----------------------------------------+
                           |     NetShare Backend & Task Router     |
                           +----------------------------------------+
                                      ^                  ^
                            REST / WS |                  | WebRTC DataChannel
                                      v                  v
                   +-------------------------------------------------+
                   |           Flutter Application Layer             |
                   |                                                 |
                   |  [Dashboard] [Assigned Tasks] [Wallet] [Profile] |
                   |  - ForegroundNodeService                        |
                   |  - TaskExecutorService & SocketService          |
                   |  - PublicDataFetch & BrowserPageInspect         |
                   +-------------------------------------------------+
                                      | Platform Channel
                                      v
                   +-------------------------------------------------+
                   |           Native Android Subsystem              |
                   |                                                 |
                   |  - NetShareVpnService (VpnService & TUN fd)    |
                   |  - TrafficPolicy (Bypass local/private subnets) |
                   |  - AndroidWebRTC (Native WebRTC Audio/Data)     |
                   +-------------------------------------------------+
```

---

## 2. Navigation & Screen Map

The application features a modern 4-tab bottom navigation structure:

1. **Home (`NodeDashboardScreen`)**:
   - Connection & TUN routing status toggle.
   - Real-time node status (`ONLINE`, `BUSY`, `OFFLINE`).
   - Live telemetry indicators: CPU load, battery temperature, RAM usage, uplink/downlink throughput.
   - Device verification state (hardware fingerprint, IP geolocated node ID).
   - Quick access to Evidence Explorer (`NodeEvidenceScreen`) and Notifications (`NotificationsScreen`).
2. **Activity (`AssignedTaskScreen`)**:
   - Assigned background tasks (`public_data_fetch`, `browser_page_inspect`).
   - Real-time task progress, status transitions (`ASSIGNED` -> `RUNNING` -> `COMPLETED`).
   - Evidence inspector link showing execution proof, payload metrics, and cryptographic hashes.
3. **Earnings (`WalletScreen`)**:
   - Available balance and lifetime earned credits.
   - Detailed ledger of completed routing session compensations and task incentives.
   - Withdrawal requests (`WithdrawalsScreen`) with local payout methods (Easypaisa, JazzCash, Bank Transfer).
4. **Profile (`ProfileScreen`)**:
   - Verified node participant profile, mobile phone verification, and security settings.
   - Dynamic backend environment switching (`USB`, `Emulator`, `LAN`, `Production`).
   - Secure session termination with server-side JWT revocation.

---

## 3. Role Policy & Access Enforcement

| Role | Access Granted? | Behavior |
| :--- | :---: | :--- |
| `node_participant` | **YES** | Full access to node operations, TUN routing, task execution, and earnings. |
| `both` | **YES** | Authorized to contribute bandwidth as a node. Operates strictly in Node Participant mode. |
| `platform_client` | **DENIED** | Blocked with guidance directing the user to the NetShare Client Web Console. |
| `admin` | **DENIED** | Blocked with guidance directing the user to the NetShare Admin Operations Portal. |

*Note: User registration on mobile is streamlined to automatically register accounts as `node_participant` without unnecessary role dropdowns.*

---

## 4. Native Android Capabilities

- **`NetShareVpnService.kt`**: Creates and manages the local `VpnService` TUN interface (`10.0.0.2/24`), protecting local sockets from routing loops.
- **`TrafficPolicy.kt`**: Strictly inspects outgoing IPv4 packets, enforces CIDR bypass for local private subnets (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `127.0.0.0/8`), ensuring only legitimate public egress traffic is proxied.
- **`ForegroundNodeService.dart`**: Ensures persistent background operation with high-priority Android notification channel (`netshare_node_bg`), preventing OS process termination.
- **`TaskExecutorService.dart`**: Safely executes headless sandboxed fetches and inspections (`PublicDataFetchExecutor`, `BrowserPageInspectExecutor`) and uploads verifiable cryptographic execution evidence.

---

## 5. Development & Running

### Prerequisites
- Flutter SDK 3.41+ (Dart 3.11+)
- Android SDK 34+
- Java JDK 21 (`JAVA_HOME` configured)

### Physical Device via USB (ADB Reverse)
Start the backend on port 8000 and connect the physical phone with USB debugging enabled. From the repository root:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\netshare-demo-connect.ps1
```

From `Netshare/netshare_node_app`:
```powershell
flutter run --dart-define=NETSHARE_ENV=usb
```

### Android Emulator
```powershell
flutter run --dart-define=NETSHARE_ENV=emulator
```

### Verification & Testing
```powershell
# Analyze codebase (0 issues)
flutter analyze

# Run Flutter automated test suites
flutter test

# Run Native Android unit tests
cd android
.\gradlew :app:testDebugUnitTest --no-daemon
cd ..

# Build Debug APK
flutter build apk --debug
```
