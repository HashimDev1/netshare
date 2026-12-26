import { useState, useEffect, useRef } from "react";
import { NavLink, Link, useNavigate, useLocation } from "react-router-dom";
import {
  LayoutDashboard,
  Link2,
  Send,
  ListChecks,
  FileBarChart,
  Activity,
  Wallet,
  Store,
  ReceiptText,
  ShieldAlert,
  Settings,
  Inbox,
  LogOut,
  Menu,
  X,
  ChevronDown,
  Clock,
  FileDiff,
  Bell,
  ShoppingCart,
  Tag,
  ShieldCheck,
  Table2,
  Sparkles,
  FolderKanban,
  ArrowLeft,
} from "lucide-react";
import { useAuth } from "../context/authState";
import { useCart } from "../context/cartState";
import ThemeToggle from "../components/common/ThemeToggle";
import axiosInstance from "../api/axiosInstance";
import useDecisionCount from "../pages/client/needsYou/useDecisionCount";
import NotificationBell from "../components/common/NotificationBell";
import "./ClientLayout.css";

function ClientLayout({
  children,
  pageTitle = "Overview",
  pageSubtitle = "Platform Client Control Panel",
  searchValue,
  onSearchChange,
  searchPlaceholder = "Search tasks, regions or URLs...",
  hideSidebar = false,
  compactTopbar = false,
  backTo = null,
  fullBleed = false,
  topbarActions = null,
}) {
  const { user, logout } = useAuth();
  const { itemCount: cartItemCount } = useCart();
  const decisionCount = useDecisionCount(!hideSidebar);
  const navigate = useNavigate();
  const location = useLocation();

  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false);
  const [walletBalance, setWalletBalance] = useState(null);

  const profileRef = useRef(null);

  const pathname = location.pathname;
  const resolvedTopbarActions = compactTopbar
    ? {
        submitTask: false,
        cart: false,
        credits: false,
        notifications: false,
        profile: false,
      }
    : {
        submitTask: pathname === "/client/dashboard",
        cart:
          pathname.startsWith("/client/marketplace") ||
          pathname.startsWith("/client/orders") ||
          pathname === "/client/checkout",
        credits: pathname === "/client/submit-task" || pathname.endsWith("/new"),
        notifications: pathname === "/client/dashboard",
        profile: pathname === "/client/dashboard",
        ...(topbarActions || {}),
      };
  const showAnyTopbarAction = Object.values(resolvedTopbarActions).some(Boolean);

  // Fetch quick wallet balance only on pages displaying the topbar credit pill
  useEffect(() => {
    if (!resolvedTopbarActions.credits) return undefined;
    let isMounted = true;
    axiosInstance
      .get("/wallet")
      .then((res) => {
        if (isMounted && res.data?.wallet) {
          setWalletBalance(res.data.wallet.balance);
        }
      })
      .catch(() => {});
    return () => {
      isMounted = false;
    };
  }, [pathname, resolvedTopbarActions.credits]);

  // Close mobile sidebar and dropdown on navigation
  useEffect(() => {
    const timer = setTimeout(() => {
      setMobileSidebarOpen(false);
      setProfileDropdownOpen(false);
    }, 0);
    return () => clearTimeout(timer);
  }, [location.pathname]);

  // Click outside to close profile dropdown
  useEffect(() => {
    function handleClickOutside(event) {
      if (profileRef.current && !profileRef.current.contains(event.target)) {
        setProfileDropdownOpen(false);
      }
    }
    function handleEscape(event) {
      if (event.key === "Escape") setProfileDropdownOpen(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  const handleLogout = () => {
    logout();
    navigate("/login");
  };

  const roleLabel =
    user?.role === "both"
      ? "Client & Node"
      : user?.role === "platform_client"
      ? "Platform Client"
      : user?.role || "Client";

  return (
    <div
      className={[
        "client-layout-root",
        hideSidebar ? "no-sidebar" : "",
        fullBleed ? "full-bleed" : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {/* Mobile Backdrop */}
      {!hideSidebar && mobileSidebarOpen && (
        <div
          className="client-mobile-backdrop"
          onClick={() => setMobileSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      {!hideSidebar && (
      <aside
        className={`client-sidebar-container ${
          mobileSidebarOpen ? "mobile-open" : ""
        }`}
      >
        <div className="client-sidebar-header">
          <Link to="/client/dashboard" className="client-brand-link">
            <div className="client-brand-info">
              <span className="client-brand-name">NetShare</span>
              <span className="client-brand-badge">CLIENT</span>
            </div>
          </Link>

          <button
            type="button"
            className="client-mobile-close-btn"
            onClick={() => setMobileSidebarOpen(false)}
            aria-label="Close navigation"
          >
            <X size={20} />
          </button>
        </div>

        <nav className="client-sidebar-nav">
          <div className="client-nav-group-label">Overview &amp; Workspaces</div>

          <NavLink
            to="/client/dashboard"
            end
            className={({ isActive }) =>
              `client-nav-item ${isActive ? "active" : ""}`
            }
          >
            <LayoutDashboard size={18} />
            <span>Overview</span>
          </NavLink>

          <NavLink
            to="/client/start"
            className={({ isActive }) => `client-nav-item ${isActive ? "active" : ""}`}
          >
            <Link2 size={18} />
            <span>Paste a link</span>
          </NavLink>

          <NavLink
            to="/client/needs-you"
            className={({ isActive }) =>
              `client-nav-item ${isActive ? "active" : ""}`
            }
          >
            <Inbox size={18} />
            <span>Needs you</span>
            {decisionCount > 0 && <span className="client-nav-count" aria-label={`${decisionCount} open`}>{decisionCount > 99 ? "99+" : decisionCount}</span>}
          </NavLink>

          <NavLink
            to="/client/intelligence"
            className={({ isActive }) =>
              `client-nav-item ${isActive ? "active" : ""}`
            }
          >
            <FolderKanban size={18} />
            <span>Projects</span>
          </NavLink>

          <NavLink
            to="/client/agent"
            className={({ isActive }) =>
              `client-nav-item ${isActive ? "active" : ""}`
            }
          >
            <Sparkles size={18} />
            <span>AI Agent</span>
          </NavLink>

          <div className="client-nav-group-label">Intelligence Services</div>

          <NavLink
            to="/client/website-data"
            className={({ isActive }) => `client-nav-item ${isActive ? "active" : ""}`}
          >
            <Table2 size={18} />
            <span>Website Data</span>
          </NavLink>

          <NavLink
            to="/client/submit-task"
            className={({ isActive }) =>
              `client-nav-item ${isActive ? "active" : ""}`
            }
          >
            <Send size={18} />
            <span>Submit Task</span>
          </NavLink>

          <NavLink
            to="/client/tasks"
            className={({ isActive }) =>
              `client-nav-item ${isActive ? "active" : ""}`
            }
          >
            <ListChecks size={18} />
            <span>My Tasks</span>
          </NavLink>

          <NavLink
            to="/client/network-availability"
            className={({ isActive }) =>
              `client-nav-item ${isActive ? "active" : ""}`
            }
          >
            <Activity size={18} />
            <span>Network Availability</span>
          </NavLink>

          <div className="client-nav-group-label">Monitoring</div>

          <NavLink
            to="/client/uptime-monitors"
            className={({ isActive }) =>
              `client-nav-item ${isActive ? "active" : ""}`
            }
          >
            <Clock size={18} />
            <span>Uptime Monitors</span>
          </NavLink>

          <NavLink
            to="/client/content-monitors"
            className={({ isActive }) =>
              `client-nav-item ${isActive ? "active" : ""}`
            }
          >
            <FileDiff size={18} />
            <span>Content Change</span>
          </NavLink>

          <NavLink
            to="/client/ecommerce-monitors"
            className={({ isActive }) => `client-nav-item ${isActive ? "active" : ""}`}
          >
            <Tag size={18} />
            <span>E-commerce Monitoring</span>
          </NavLink>

          <NavLink
            to="/client/ssl-monitors"
            className={({ isActive }) => `client-nav-item ${isActive ? "active" : ""}`}
          >
            <ShieldCheck size={18} />
            <span>SSL Monitors</span>
          </NavLink>

          <div className="client-nav-group-label">Reports &amp; Alerts</div>

          <NavLink
            to="/client/results"
            className={({ isActive }) =>
              `client-nav-item ${isActive ? "active" : ""}`
            }
          >
            <FileBarChart size={18} />
            <span>Reports &amp; Evidence</span>
          </NavLink>

          <NavLink
            to="/client/notifications"
            className={({ isActive }) =>
              `client-nav-item ${isActive ? "active" : ""}`
            }
          >
            <Bell size={18} />
            <span>Notifications</span>
          </NavLink>

          <div className="client-nav-group-label">Account</div>

          <NavLink
            to="/client/wallet"
            className={({ isActive }) =>
              `client-nav-item ${isActive ? "active" : ""}`
            }
          >
            <Wallet size={18} />
            <span>Wallet & Billing</span>
          </NavLink>

          <NavLink
            to="/client/marketplace"
            className={({ isActive }) =>
              `client-nav-item ${isActive ? "active" : ""}`
            }
          >
            <Store size={18} />
            <span>Marketplace</span>
          </NavLink>

          <NavLink
            to="/client/cart"
            className={({ isActive }) =>
              `client-nav-item ${isActive ? "active" : ""}`
            }
          >
            <ShoppingCart size={18} />
            <span>Cart{cartItemCount > 0 ? ` (${cartItemCount})` : ""}</span>
          </NavLink>

          <NavLink
            to="/client/orders"
            className={({ isActive }) =>
              `client-nav-item ${isActive ? "active" : ""}`
            }
          >
            <ReceiptText size={18} />
            <span>My Orders</span>
          </NavLink>

          <NavLink
            to="/disputes"
            className={({ isActive }) =>
              `client-nav-item ${isActive ? "active" : ""}`
            }
          >
            <ShieldAlert size={18} />
            <span>Disputes</span>
          </NavLink>

          <NavLink
            to="/client/profile"
            className={({ isActive }) =>
              `client-nav-item ${isActive ? "active" : ""}`
            }
          >
            <Settings size={18} />
            <span>Settings</span>
          </NavLink>
        </nav>

        {/* Sidebar Footer */}
        <div className="client-sidebar-footer">
          <button
            type="button"
            className="client-sidebar-logout-btn"
            onClick={handleLogout}
          >
            <LogOut size={16} />
            <span>Logout</span>
          </button>
        </div>
      </aside>
      )}

      {/* Main Container */}
      <div className="client-main-wrapper">
        {/* Topbar */}
        <header className="client-topbar-container">
          <div className="client-topbar-left">
            {!hideSidebar && (
              <button
                type="button"
                className="client-hamburger-btn"
                onClick={() => setMobileSidebarOpen(true)}
                aria-label="Open sidebar"
              >
                <Menu size={22} />
              </button>
            )}

            {backTo?.to && (
              <Link to={backTo.to} className="client-topbar-back-link">
                <ArrowLeft size={15} />
                <span>{backTo.label || "Back to Workspace"}</span>
              </Link>
            )}

            <div className="client-header-title-box">
              {pageSubtitle ? (
                <span className="client-header-breadcrumb">{pageSubtitle}</span>
              ) : null}
              <h2 className="client-header-title">{pageTitle}</h2>
            </div>
          </div>

          {/* Search bar (functional when props provided) */}
          {typeof onSearchChange === "function" && (
            <div className="client-topbar-search">
              <input
                type="text"
                placeholder={searchPlaceholder}
                value={searchValue || ""}
                onChange={(e) => onSearchChange(e.target.value)}
                className="client-search-input"
              />
            </div>
          )}

          {showAnyTopbarAction ? (
            <div className="client-topbar-right">
              <ThemeToggle compact />
              {resolvedTopbarActions.submitTask && (
                <Link to="/client/submit-task" className="client-topbar-cta">
                  <span>Submit Task</span>
                </Link>
              )}

              {resolvedTopbarActions.cart && (
                <Link
                  to="/client/cart"
                  className="client-cart-pill"
                  title="View shopping cart"
                  aria-label={`Shopping cart (${cartItemCount} items)`}
                >
                  <ShoppingCart size={16} />
                  {cartItemCount > 0 && (
                    <span className="client-cart-badge">{cartItemCount}</span>
                  )}
                </Link>
              )}

              {resolvedTopbarActions.credits && (
                <Link
                  to="/client/wallet"
                  className="client-wallet-pill"
                  title="View wallet & transactions"
                >
                  <div className="client-wallet-pill-body">
                    <span className="client-wallet-pill-val">
                      {walletBalance !== null ? walletBalance : "--"}
                    </span>
                    <span className="client-wallet-pill-unit">credits</span>
                  </div>
                </Link>
              )}

              {resolvedTopbarActions.notifications && <NotificationBell />}

              {resolvedTopbarActions.profile && (
                <div className="client-profile-dropdown-wrapper" ref={profileRef}>
                  <button
                    type="button"
                    className={`client-profile-trigger ${
                      profileDropdownOpen ? "active" : ""
                    }`}
                    onClick={() => setProfileDropdownOpen((prev) => !prev)}
                    aria-expanded={profileDropdownOpen}
                    aria-label="User profile menu"
                  >
                    <div className="client-user-avatar">
                      {user?.name?.charAt(0)?.toUpperCase() || "C"}
                    </div>
                    <div className="client-user-meta">
                      <span className="client-user-name">
                        {user?.name || "Client"}
                      </span>
                      <span className="client-user-role">{roleLabel}</span>
                    </div>
                    <ChevronDown
                      size={14}
                      className={`client-chevron ${
                        profileDropdownOpen ? "rotate" : ""
                      }`}
                    />
                  </button>

                  {profileDropdownOpen && (
                    <div className="client-profile-menu" role="menu" aria-label="Account menu">
                      <div className="client-profile-menu-header">
                        <div className="client-menu-avatar" aria-hidden="true">
                          {user?.name?.charAt(0)?.toUpperCase() || "C"}
                        </div>
                        <div className="client-menu-identity">
                          <p className="client-menu-user-name">{user?.name || "Client"}</p>
                          <p className="client-menu-user-email">{user?.email || ""}</p>
                          <span className="client-menu-role-tag">{roleLabel}</span>
                        </div>
                      </div>

                      <div className="client-profile-menu-links">
                        <Link
                          to="/client/profile"
                          className="client-menu-link"
                          role="menuitem"
                          onClick={() => setProfileDropdownOpen(false)}
                        >
                          <span>Account Settings</span>
                        </Link>

                        <Link
                          to="/client/wallet"
                          className="client-menu-link"
                          role="menuitem"
                          onClick={() => setProfileDropdownOpen(false)}
                        >
                          <span>Wallet &amp; Credits</span>
                        </Link>

                        <Link
                          to="/client/tasks"
                          className="client-menu-link"
                          role="menuitem"
                          onClick={() => setProfileDropdownOpen(false)}
                        >
                          <span>My Testing Tasks</span>
                        </Link>
                      </div>

                      <div className="client-profile-menu-footer">
                        <button
                          type="button"
                          className="client-menu-logout-btn"
                          role="menuitem"
                          onClick={handleLogout}
                        >
                          <span>Sign Out</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="client-topbar-theme-only">
              <ThemeToggle compact />
            </div>
          )}
        </header>

        {/* Content Section */}
        <main className="client-layout-content">{children}</main>
      </div>
    </div>
  );
}

export default ClientLayout;
