import { lazy, Suspense } from "react";
import { Routes, Route } from "react-router-dom";

import Login from "../pages/auth/Login";
import Register from "../pages/auth/Register";
import VerifySignupOtp from "../pages/auth/VerifySignupOtp";
import ForgotPassword from "../pages/auth/ForgotPassword";
import VerifyResetOtp from "../pages/auth/VerifyResetOtp";
import ResetPassword from "../pages/auth/ResetPassword";

import ClientDashboard from "../pages/client/ClientDashboard";
import NetworkAvailability from "../pages/client/NetworkAvailability";
import SubmitTask from "../pages/client/SubmitTask";
import MyTasks from "../pages/client/MyTasks";
import TaskDetails from "../pages/client/TaskDetails";
import TaskResults from "../pages/client/TaskResults";
import ClientWallet from "../pages/client/ClientWallet";
import Marketplace from "../pages/client/Marketplace";
import MyOrders from "../pages/client/MyOrders";
import UptimeMonitors from "../pages/client/UptimeMonitors";
import CreateUptimeMonitor from "../pages/client/CreateUptimeMonitor";
import UptimeMonitorDetails from "../pages/client/UptimeMonitorDetails";
import ContentChangeMonitors from "../pages/client/ContentChangeMonitors";
import CreateContentChangeMonitor from "../pages/client/CreateContentChangeMonitor";
import ContentChangeMonitorDetails from "../pages/client/ContentChangeMonitorDetails";

import NodeDashboard from "../pages/node/NodeDashboard";
import NodeParticipation from "../pages/node/NodeParticipation";
import NodeSession from "../pages/node/NodeSession";
import NodeWallet from "../pages/node/NodeWallet";

import AdminDashboard from "../pages/admin/AdminDashboard";
import ManageUsers from "../pages/admin/ManageUsers";
import ManageNodes from "../pages/admin/ManageNodes";
import ManageTasks from "../pages/admin/ManageTasks";
import Transactions from "../pages/admin/Transactions";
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

      <Route
        path="/node/marketplace"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["node_participant", "both", "admin"]}>
              <Marketplace />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/node/orders"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["node_participant", "both", "admin"]}>
              <MyOrders />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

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
              <UptimeMonitors />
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
              <ContentChangeMonitors />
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
              <ContentChangeMonitorDetails />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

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

      <Route
        path="/client/marketplace"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both", "node_participant", "admin"]}>
              <Marketplace />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

      <Route
        path="/client/orders"
        element={
          <ProtectedRoute>
            <RoleRoute allowedRoles={["platform_client", "both", "node_participant", "admin"]}>
              <MyOrders />
            </RoleRoute>
          </ProtectedRoute>
        }
      />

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
