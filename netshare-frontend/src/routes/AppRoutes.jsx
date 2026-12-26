import { lazy, Suspense } from "react";
import { Routes, Route } from "react-router-dom";

import Login from "../pages/auth/Login";
import Register from "../pages/auth/Register";
import VerifySignupOtp from "../pages/auth/VerifySignupOtp";
import ForgotPassword from "../pages/auth/ForgotPassword";
import VerifyResetOtp from "../pages/auth/VerifyResetOtp";
import ResetPassword from "../pages/auth/ResetPassword";

import ClientDashboard from "../pages/client/ClientDashboard";
import Alarms from "../pages/client/alarms/Alarms";
import MorningEmail from "../pages/client/morning/MorningEmail";
import RivalBoard from "../pages/client/rivals/RivalBoard";
import NeedsYou from "../pages/client/needsYou/NeedsYou";
import UptimeIncident from "../pages/client/incident/UptimeIncident";
import NetworkAvailability from "../pages/client/NetworkAvailability";
import SubmitTask from "../pages/client/SubmitTask";
import MyTasks from "../pages/client/MyTasks";
import TaskDetails from "../pages/client/TaskDetails";
import TaskResults from "../pages/client/TaskResults";
import ClientWallet from "../pages/client/ClientWallet";
import ClientNotifications from "../pages/client/ClientNotifications";
import Marketplace from "../pages/client/Marketplace";
import CartPage from "../pages/client/CartPage";
import CheckoutPage from "../pages/client/CheckoutPage";
import PaymentResultPage from "../pages/client/PaymentResultPage";
import TopUpResultPage from "../pages/client/TopUpResultPage";
import MyOrders from "../pages/client/MyOrders";
import OrderDetails from "../pages/client/OrderDetails";
import UptimeList from "../pages/client/watchList/UptimeList";
import CreateUptimeMonitor from "../pages/client/CreateUptimeMonitor";
import UptimeMonitorDetails from "../pages/client/UptimeMonitorDetails";
import UptimeOverview from "../pages/client/overview/UptimeOverview";
import ContentList from "../pages/client/watchList/ContentList";
import CreateContentChangeMonitor from "../pages/client/CreateContentChangeMonitor";
import ContentChangeMonitorDetails from "../pages/client/ContentChangeMonitorDetails";
import ContentOverview from "../pages/client/overview/ContentOverview";
import PriceDecision from "../pages/client/priceDecision/PriceDecision";
import ChangeReview from "../pages/client/changeReview/ChangeReview";
import PriceBoard from "../pages/client/priceBoard/PriceBoard";
import AddProducts from "../pages/client/priceBoard/AddProducts";
import CreateEcommerceMonitor from "../pages/client/CreateEcommerceMonitor";
import EcommerceMonitorDetails from "../pages/client/EcommerceMonitorDetails";
import ProductOverview from "../pages/client/overview/ProductOverview";
import CertificateList from "../pages/client/watchList/CertificateList";
import CreateSslMonitor from "../pages/client/CreateSslMonitor";
import SslMonitorDetails from "../pages/client/SslMonitorDetails";
import CertificateOverview from "../pages/client/overview/CertificateOverview";
import LinkStart from "../pages/client/pasteLink/LinkStart";
import WebsiteData from "../pages/client/websiteData/WebsiteData";
import WebsiteResult from "../pages/client/websiteData/WebsiteResult";
import IntelligenceDashboard from "../pages/client/IntelligenceDashboard";
import IntelligenceWorkspace from "../pages/client/IntelligenceWorkspace";
import UniversalAgentWorkspace from "../pages/client/UniversalAgentWorkspace";

import NodeDashboard from "../pages/node/NodeDashboard";
import NodeParticipation from "../pages/node/NodeParticipation";
import NodeSession from "../pages/node/NodeSession";
import NodeWallet from "../pages/node/NodeWallet";

import AdminDashboard from "../pages/admin/AdminDashboard";
import ManageUsers from "../pages/admin/ManageUsers";
import ManageNodes from "../pages/admin/ManageNodes";
import ManageTasks from "../pages/admin/ManageTasks";
import ManageMonitors from "../pages/admin/ManageMonitors";
import AdminIntelligence from "../pages/admin/AdminIntelligence";
import AdminInfrastructure from "../pages/admin/AdminInfrastructure";
import Transactions from "../pages/admin/Transactions";
import AdminBilling from "../pages/admin/AdminBilling";
import Payments from "../pages/admin/Payments";
import Operations from '../pages/admin/Operations';
import Disputes from '../pages/common/Disputes';
import MarketplaceProducts from "../pages/admin/MarketplaceProducts";
import MarketplaceOrders from "../pages/admin/MarketplaceOrders";

import Profile from "../pages/common/Profile";

import ProtectedRoute from "../components/common/ProtectedRoute";
import RoleRoute from "../components/common/RoleRoute";

import LandingPage from "../pages/LandingPage";

const ResultsDemo = import.meta.env.DEV ? lazy(() => import("../pages/client/ResultsDemo")) : null;

function AppRoutes() {
  return (
    <Routes>
      {import.meta.env.DEV && <Route path="/dev/results" element={<Suspense fallback={<p>Loading preview...</p>}><ResultsDemo /></Suspense>} />}
      <Route path="/disputes" element={<ProtectedRoute><Disputes /></ProtectedRoute>} />
      <Route path="/admin/operations" element={<ProtectedRoute><RoleRoute allowedRoles={["admin"]}><Operations /></RoleRoute></ProtectedRoute>} />
      <Route path="/" element={<LandingPage />} />

      {/* Auth Routes */}
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/verify-signup-otp" element={<VerifySignupOtp />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/verify-reset-otp" element={<VerifyResetOtp />} />
      <Route path="/reset-password" element={<ResetPassword />} />

      {/* Node Participant Routes */}
      <Route
        path="/node/dashboard"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["node_participant", "both", "admin"]}>
              <NodeDashboard />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/node/participation"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["node_participant", "both", "admin"]}>
              <NodeParticipation />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/node/session"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["node_participant", "both", "admin"]}>
              <NodeSession />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/node/wallet"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["node_participant", "both", "admin"]}>
              <NodeWallet />
            </RoleRoute>
          </ProtectedRoute>
        }
      />
      <Route path="/node/wallet/topup/result" element={<ProtectedRoute><RoleRoute allowedRoles={["node_participant", "both", "admin"]}><TopUpResultPage /></RoleRoute></ProtectedRoute>} />

      <Route path="/node/orders" element={<ProtectedRoute><RoleRoute allowedRoles={["node_participant", "both"]}><MyOrders /></RoleRoute></ProtectedRoute>} />
      <Route path="/node/marketplace" element={<ProtectedRoute><RoleRoute allowedRoles={["node_participant", "both"]}><Marketplace /></RoleRoute></ProtectedRoute>} />
      <Route path="/node/cart" element={<ProtectedRoute><RoleRoute allowedRoles={["node_participant", "both"]}><CartPage /></RoleRoute></ProtectedRoute>} />
      <Route path="/node/checkout" element={<ProtectedRoute><RoleRoute allowedRoles={["node_participant", "both"]}><CheckoutPage /></RoleRoute></ProtectedRoute>} />
      <Route path="/node/checkout/success" element={<ProtectedRoute><RoleRoute allowedRoles={["node_participant", "both"]}><PaymentResultPage mode="success" /></RoleRoute></ProtectedRoute>} />
      <Route path="/node/checkout/cancel" element={<ProtectedRoute><RoleRoute allowedRoles={["node_participant", "both"]}><PaymentResultPage mode="cancelled" /></RoleRoute></ProtectedRoute>} />
      <Route path="/node/checkout/pending" element={<ProtectedRoute><RoleRoute allowedRoles={["node_participant", "both"]}><PaymentResultPage mode="pending" /></RoleRoute></ProtectedRoute>} />
      <Route path="/node/checkout/failed" element={<ProtectedRoute><RoleRoute allowedRoles={["node_participant", "both"]}><PaymentResultPage mode="failed" /></RoleRoute></ProtectedRoute>} />
      <Route path="/node/orders/:id" element={<ProtectedRoute><RoleRoute allowedRoles={["node_participant", "both"]}><OrderDetails /></RoleRoute></ProtectedRoute>} />
      <Route path="/node/profile" element={<ProtectedRoute><RoleRoute allowedRoles={["node_participant", "both", "admin"]}><Profile /></RoleRoute></ProtectedRoute>} />

      {/* Client & Both Routes */}
      <Route
        path="/client/dashboard"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <ClientDashboard />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route path="/client/uptime-monitors/:id/incidents/:sequence" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><UptimeIncident /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/uptime-monitors/alarms" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><Alarms /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/content-monitors/rivals" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><RivalBoard /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/content-monitors/morning" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><MorningEmail /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/needs-you" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><NeedsYou /></RoleRoute></ProtectedRoute>} />

      <Route
        path="/client/intelligence"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <IntelligenceDashboard />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/client/intelligence/new"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <IntelligenceDashboard initialCreateOpen />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/client/intelligence/projects/:id"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <IntelligenceWorkspace mode="detail" />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/client/agent"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <UniversalAgentWorkspace />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/client/agent/:sessionId"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <UniversalAgentWorkspace />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/client/network-availability"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <NetworkAvailability />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/client/submit-task"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <SubmitTask />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/client/tasks"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <MyTasks />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route path="/client/results" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><TaskResults /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/tasks/:id" element={
        <ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><TaskDetails /></RoleRoute></ProtectedRoute>
      } />

      <Route
        path="/client/uptime-monitors"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <UptimeList />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/client/uptime-monitors/new"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <CreateUptimeMonitor />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/client/uptime-monitors/:id"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <UptimeOverview />
            </RoleRoute>
          </ProtectedRoute>
        }
      />
      <Route
        path="/client/uptime-monitors/:id/history"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <UptimeMonitorDetails />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/client/content-monitors"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <ContentList />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/client/content-monitors/new"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <CreateContentChangeMonitor />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/client/content-monitors/:id"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <ContentOverview />
            </RoleRoute>
          </ProtectedRoute>
        }
      />
      <Route
        path="/client/content-monitors/:id/history"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <ContentChangeMonitorDetails />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route path="/client/content-monitors/:id/review" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><ChangeReview /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/ecommerce-monitors/:id/decision" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><PriceDecision /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/ecommerce-monitors" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><PriceBoard /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/ecommerce-monitors/add" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><AddProducts /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/ecommerce-monitors/new" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><CreateEcommerceMonitor /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/ecommerce-monitors/:id" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><ProductOverview /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/ecommerce-monitors/:id/history" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><EcommerceMonitorDetails /></RoleRoute></ProtectedRoute>} />

      <Route path="/client/start" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><LinkStart /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/website-data" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><WebsiteData /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/website-data/:id" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><WebsiteResult /></RoleRoute></ProtectedRoute>} />

      <Route path="/client/ssl-monitors" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><CertificateList /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/ssl-monitors/new" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><CreateSslMonitor /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/ssl-monitors/:id" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><CertificateOverview /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/ssl-monitors/:id/history" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><SslMonitorDetails /></RoleRoute></ProtectedRoute>} />

      <Route
        path="/client/wallet"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <ClientWallet />
            </RoleRoute>
          </ProtectedRoute>
        }
      />
      <Route path="/client/wallet/topup/result" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both"]}><TopUpResultPage /></RoleRoute></ProtectedRoute>} />

      <Route
        path="/client/notifications"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both"]}>
              <ClientNotifications />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/client/marketplace"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both", "node_participant"]}>
              <Marketplace />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/client/orders"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both", "node_participant"]}>
              <MyOrders />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route path="/client/cart" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both", "node_participant"]}><CartPage /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/checkout" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both", "node_participant"]}><CheckoutPage /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/checkout/success" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both", "node_participant"]}><PaymentResultPage mode="success" /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/checkout/cancel" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both", "node_participant"]}><PaymentResultPage mode="cancelled" /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/checkout/pending" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both", "node_participant"]}><PaymentResultPage mode="pending" /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/checkout/failed" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both", "node_participant"]}><PaymentResultPage mode="failed" /></RoleRoute></ProtectedRoute>} />
      <Route path="/client/orders/:id" element={<ProtectedRoute><RoleRoute allowedRoles={["platform_client", "both", "node_participant"]}><OrderDetails /></RoleRoute></ProtectedRoute>} />

      <Route
        path="/client/profile"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both", "node_participant", "admin"]}>
              <Profile />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      {/* Admin Routes */}
      <Route
        path="/admin/dashboard"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["admin"]}>
              <AdminDashboard />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/users"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["admin"]}>
              <ManageUsers />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/nodes"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["admin"]}>
              <ManageNodes />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/tasks"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["admin"]}>
              <ManageTasks />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/monitors"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["admin"]}>
              <ManageMonitors />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/intelligence"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["admin"]}>
              <AdminIntelligence />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/infrastructure"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["admin"]}>
              <AdminInfrastructure />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/transactions"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["admin"]}>
              <Transactions />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/billing"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["admin"]}>
              <AdminBilling />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/payments"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["admin"]}>
              <Payments />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/marketplace/products"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["admin"]}>
              <MarketplaceProducts />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/marketplace/orders"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["admin"]}>
              <MarketplaceOrders />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/profile"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["admin"]}>
              <Profile />
            </RoleRoute>
          </ProtectedRoute>
        }
      />
    </Routes>
  );
}

export default AppRoutes;
