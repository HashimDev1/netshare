import { useState, useEffect } from "react";
import { NavLink, Link, useLocation, useNavigate } from "react-router-dom";
import {
  LayoutDashboard,
  Users,
  Server,
  ListChecks,
  Wallet,
  Store,
  PackageCheck,
  ShieldCheck,
  BrainCircuit,
  LogOut,
  Menu,
  X,
} from "lucide-react";
import { useAuth } from "../context/authState";
import NotificationBell from "../components/common/NotificationBell";
import ThemeToggle from "../components/common/ThemeToggle";
import "./AdminLayout.css";

function AdminLayout({ children }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setMobileSidebarOpen(false);
    }, 0);
    return () => clearTimeout(timer);
  }, [pathname]);

  const pageMeta = pathname.startsWith("/admin/marketplace/products")
    ? ["Marketplace Products", "Manage the catalog, PKR pricing, and digital vault."]
    : pathname.startsWith("/admin/marketplace/orders")
      ? ["Marketplace Orders", "Review Safepay transactions and deliver customer orders."]
      : ({
          "/admin/dashboard": ["Admin Dashboard", "Monitor users, nodes, tasks, credits, and marketplace activity."],
          "/admin/users": ["Users", "Review accounts, roles, verification, and access."],
          "/admin/nodes": ["Nodes", "Monitor registered devices and network availability."],
          "/admin/tasks": ["Tasks", "Review execution activity and task outcomes."],
          "/admin/monitors": ["Monitors", "Review and moderate scheduled client monitors across regions."],
          "/admin/intelligence": ["Intelligence Oversight", "Inspect research projects, node provenance, AI provider telemetry, approvals, and exports."],
          "/admin/infrastructure": ["Infrastructure & Integrations", "Inspect live TURN relay, Redis queue, ML service, and SMTP delivery status."],
          "/admin/transactions": ["Transactions", "Audit credit movements across the platform."],
          "/admin/billing": ["Billing & Revenue", "Configure revenue sharing, service pricing, financial reports, and reconciliation."],
          "/admin/payments": ["Payments", "Review top ups and withdrawal requests."],
          "/admin/operations": ["Operations", "Review alerts, reports, and dispute cases."],
          "/admin/profile": ["Account Profile", "Manage your administrator profile and security settings."],
        }[pathname] || ["Admin", "NetShare administration"]);

  const handleLogout = () => {
    logout();
    navigate("/login");
  };

  return (
    <div className="admin-layout">
      {mobileSidebarOpen && (
        <div
          className="admin-mobile-backdrop"
          onClick={() => setMobileSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside className={`admin-sidebar ${mobileSidebarOpen ? "mobile-open" : ""}`}>
        <div className="admin-logo">
          <Link to="/admin/dashboard" className="admin-brand-link">
            <span className="admin-brand-name">NetShare</span>
            <span className="admin-brand-badge">ADMIN</span>
          </Link>
          <button
            type="button"
            className="admin-mobile-close-btn"
            onClick={() => setMobileSidebarOpen(false)}
            aria-label="Close navigation"
          >
            <X size={20} />
          </button>
        </div>

        <nav className="admin-nav">
          <span className="admin-nav-section-label">Platform</span>
          <NavLink to="/admin/dashboard">
            <LayoutDashboard size={18} />
            Dashboard
          </NavLink>

          <NavLink to="/admin/users">
            <Users size={18} />
            Users
          </NavLink>

          <NavLink to="/admin/nodes">
            <Server size={18} />
            Nodes
          </NavLink>

          <NavLink to="/admin/tasks">
            <ListChecks size={18} />
            Tasks
          </NavLink>

          <NavLink to="/admin/monitors">
            <ShieldCheck size={18} />
            Monitors
          </NavLink>

          <NavLink to="/admin/intelligence">
            <BrainCircuit size={18} />
            Intelligence
          </NavLink>

          <span className="admin-nav-section-label">Finance &amp; Catalog</span>
          <NavLink to="/admin/transactions">
            <Wallet size={18} />
            Transactions
          </NavLink>

          <NavLink to="/admin/billing">
            <Wallet size={18} />
            Billing &amp; Policy
          </NavLink>

          <NavLink to="/admin/payments">
            <Wallet size={18} />
            Payments
          </NavLink>

          <NavLink to="/admin/marketplace/products">
            <Store size={18} />
            Products
          </NavLink>

          <NavLink to="/admin/marketplace/orders">
            <PackageCheck size={18} />
            Orders
          </NavLink>

          <span className="admin-nav-section-label">Operations</span>
          <NavLink to="/admin/operations">
            <ListChecks size={18} />
            Alerts &amp; Disputes
          </NavLink>

          <NavLink to="/admin/infrastructure">
            <Server size={18} />
            Infrastructure
          </NavLink>
        </nav>

        <button type="button" className="admin-logout-btn" onClick={handleLogout}>
          <LogOut size={16} />
          <span>Logout</span>
        </button>
      </aside>

      <main className="admin-main">
        <header className="admin-topbar">
          <div className="admin-topbar-left">
            <button
              type="button"
              className="admin-hamburger-btn"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open sidebar"
            >
              <Menu size={22} />
            </button>
            <div>
              <h2>{pageMeta[0]}</h2>
              {pageMeta[1] ? <p>{pageMeta[1]}</p> : null}
            </div>
          </div>

          <div className="admin-topbar-right">
            <ThemeToggle compact />
            <NotificationBell />

            <Link to="/admin/profile" className="admin-user-pill">
              <div className="admin-avatar">
                {user?.name?.charAt(0)?.toUpperCase() || "A"}
              </div>

              <div>
                <h5>{user?.name || "Admin"}</h5>
                <span>{user?.role || "admin"}</span>
              </div>
            </Link>
          </div>
        </header>

        <section className="admin-content">{children}</section>
      </main>
    </div>
  );
}

export default AdminLayout;
