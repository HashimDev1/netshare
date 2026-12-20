import { useState, useEffect, useRef } from "react";
import { NavLink, Link, useLocation, useNavigate } from "react-router-dom";
import {
  LayoutDashboard,
  Activity,
  Radio,
  Wallet,
  Store,
  ReceiptText,
  LogOut,
  ShoppingCart,
  Menu,
  X,
  ChevronDown,
  Settings,
} from "lucide-react";
import { useAuth } from "../context/authState";
import { useCart } from "../context/cartState";
import axiosInstance from "../api/axiosInstance";
import NotificationBell from "../components/common/NotificationBell";
import { getNodeDashboard } from "../api/nodeApi";
import StatusBadge from "../components/common/StatusBadge";
import ThemeToggle from "../components/common/ThemeToggle";
import "./NodeLayout.css";

function NodeLayout({ children }) {
  const { user, logout } = useAuth();
  const { itemCount: cartItemCount } = useCart();
  const navigate = useNavigate();
  const location = useLocation();
  const [nodeStatus, setNodeStatus] = useState("inactive");
  const [deviceName, setDeviceName] = useState("");
  const [walletBalance, setWalletBalance] = useState(null);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false);
  const profileRef = useRef(null);

  useEffect(() => {
    let isMounted = true;
    const fetchStatus = async () => {
      try {
        const [nodeRes, walletRes] = await Promise.allSettled([
          getNodeDashboard(),
          axiosInstance.get("/wallet"),
        ]);
        if (!isMounted) return;
        if (nodeRes.status === "fulfilled" && nodeRes.value) {
          setNodeStatus(nodeRes.value.status || "inactive");
          if (nodeRes.value.device?.deviceName) {
            setDeviceName(nodeRes.value.device.deviceName);
          }
          if (nodeRes.value.walletBalance != null) {
            setWalletBalance(nodeRes.value.walletBalance);
          }
        }
        if (walletRes.status === "fulfilled" && walletRes.value?.data?.wallet) {
          setWalletBalance(walletRes.value.data.wallet.balance);
        }
      } catch {
        // Node may not be registered yet
      }
    };

    fetchStatus();
    const interval = setInterval(fetchStatus, 15000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [location.pathname]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setMobileSidebarOpen(false);
      setProfileDropdownOpen(false);
    }, 0);
    return () => clearTimeout(timer);
  }, [location.pathname]);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (profileRef.current && !profileRef.current.contains(event.target)) {
        setProfileDropdownOpen(false);
      }
    };
    const handleEscape = (event) => {
      if (event.key === "Escape") setProfileDropdownOpen(false);
    };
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

  const p = location.pathname;
  const currentPage = p.startsWith("/node/session")
    ? { title: "Live Session", subtitle: "Monitor node health and verified session telemetry" }
    : p.startsWith("/node/participation")
      ? { title: "Participation Settings", subtitle: "Control when this device contributes to NetShare" }
      : p.startsWith("/node/wallet")
        ? { title: "Earnings & Wallet", subtitle: "Review earned credits and withdrawal activity" }
        : p.startsWith("/node/marketplace")
          ? { title: "Marketplace", subtitle: "Browse digital rewards and services" }
          : p.startsWith("/node/cart")
            ? { title: "Shopping Cart", subtitle: "Review items before Safepay checkout" }
            : p.startsWith("/node/checkout")
              ? { title: "Safepay Checkout", subtitle: "Authorize PKR payment via Safepay" }
              : p.startsWith("/node/orders/")
                ? { title: "Order Details", subtitle: "Line items, deliverables, and payment audit" }
                : p.startsWith("/node/orders")
                  ? { title: "Marketplace Orders", subtitle: "Review redeemed rewards and digital deliverables" }
                  : p.startsWith("/node/profile")
                    ? { title: "Account Settings", subtitle: "Manage your participant profile and security" }
                    : p.startsWith("/disputes")
                      ? { title: "Disputes", subtitle: "Submit and track reviews for participant activity" }
                      : {
                          title: `Welcome, ${user?.name || "Participant"}`,
                          subtitle: "Earn credits by contributing bandwidth to secure web testing",
                        };

  const roleLabel =
    user?.role === "both"
      ? "Client & Node"
      : user?.role === "node_participant"
        ? "Node Participant"
        : user?.role?.replace("_", " ") || "Node";

  return (
    <div className="node-layout">
      {mobileSidebarOpen && (
        <div
          className="node-mobile-backdrop"
          onClick={() => setMobileSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside className={`node-sidebar ${mobileSidebarOpen ? "mobile-open" : ""}`}>
        <div className="node-logo">
          <Link to="/node/dashboard" className="node-brand-link">
            <span className="node-brand-name">NetShare</span>
            <span className="node-brand-badge">NODE</span>
          </Link>
          <button
            type="button"
            className="node-mobile-close-btn"
            onClick={() => setMobileSidebarOpen(false)}
            aria-label="Close navigation"
          >
            <X size={20} />
          </button>
        </div>

        <nav className="node-nav">
          <span className="node-nav-section-label">Network</span>
          <NavLink to="/node/dashboard" className={({ isActive }) => (isActive ? "active" : "")}>
            <LayoutDashboard size={18} />
            Dashboard
          </NavLink>

          <NavLink to="/node/participation" className={({ isActive }) => (isActive ? "active" : "")}>
            <Activity size={18} />
            Participation
          </NavLink>

          <NavLink to="/node/session" className={({ isActive }) => (isActive ? "active" : "")}>
            <Radio size={18} />
            Live Session
          </NavLink>

          <span className="node-nav-section-label">Earnings &amp; Services</span>
          <NavLink to="/node/wallet" className={({ isActive }) => (isActive ? "active" : "")}>
            <Wallet size={18} />
            Earnings &amp; Wallet
          </NavLink>

          <NavLink to="/node/marketplace" className={({ isActive }) => (isActive ? "active" : "")}>
            <Store size={18} />
            Marketplace
          </NavLink>

          <NavLink to="/node/cart" className={({ isActive }) => (isActive ? "active" : "")}>
            <ShoppingCart size={18} />
            Cart{cartItemCount > 0 ? ` (${cartItemCount})` : ""}
          </NavLink>

          <NavLink to="/node/orders" className={({ isActive }) => (isActive ? "active" : "")}>
            <ReceiptText size={18} />
            My Orders
          </NavLink>

          <NavLink to="/disputes" className={({ isActive }) => (isActive ? "active" : "")}>
            <Activity size={18} />
            Disputes
          </NavLink>

          <span className="node-nav-section-label">Account</span>
          <NavLink to="/node/profile" className={({ isActive }) => (isActive ? "active" : "")}>
            <Settings size={18} />
            Settings
          </NavLink>
        </nav>

        <button type="button" className="node-logout-btn" onClick={handleLogout}>
          <LogOut size={16} />
          <span>Logout</span>
        </button>
      </aside>

      <main className="node-main">
        <header className="node-topbar">
          <div className="node-topbar-left">
            <button
              type="button"
              className="node-hamburger-btn"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open navigation"
            >
              <Menu size={22} />
            </button>
            <div className="node-header-title-box">
              <h2>{currentPage.title}</h2>
              {currentPage.subtitle ? <p>{currentPage.subtitle}</p> : null}
            </div>
          </div>

          <div className="node-topbar-right">
            <ThemeToggle compact />
            <div className="node-status-indicator">
              <span className="node-device-name">{deviceName || "Desktop Node"}</span>
              <StatusBadge status={nodeStatus} />
            </div>

            <Link
              to="/node/cart"
              className="node-cart-pill"
              title="View shopping cart"
              aria-label={`Shopping cart (${cartItemCount} items)`}
            >
              <ShoppingCart size={16} />
              {cartItemCount > 0 && (
                <span className="node-cart-badge">{cartItemCount}</span>
              )}
            </Link>

            <Link to="/node/wallet" className="node-wallet-pill" title="View earnings & wallet">
              <span className="node-wallet-pill-val">
                {walletBalance !== null ? walletBalance : "--"}
              </span>
              <span className="node-wallet-pill-unit">credits</span>
            </Link>

            <NotificationBell />

            <div className="node-profile-dropdown-wrapper" ref={profileRef}>
              <button
                type="button"
                className={`node-user-pill ${profileDropdownOpen ? "active" : ""}`}
                onClick={() => setProfileDropdownOpen((prev) => !prev)}
                aria-expanded={profileDropdownOpen}
                aria-label="User profile menu"
              >
                <div className="node-avatar">
                  {user?.name?.charAt(0)?.toUpperCase() || "N"}
                </div>
                <div className="node-user-info">
                  <h5>{user?.name || "Participant"}</h5>
                  <span>{roleLabel}</span>
                </div>
                <ChevronDown
                  size={14}
                  className={`node-chevron ${profileDropdownOpen ? "rotate" : ""}`}
                />
              </button>

              {profileDropdownOpen && (
                <div className="node-profile-menu" role="menu" aria-label="Participant account menu">
                  <div className="node-profile-menu-header">
                    <div className="node-menu-avatar" aria-hidden="true">
                      {user?.name?.charAt(0)?.toUpperCase() || "N"}
                    </div>
                    <div className="node-menu-identity">
                      <p className="node-menu-user-name">{user?.name || "Participant"}</p>
                      <p className="node-menu-user-email">{user?.email || ""}</p>
                      <span className="node-menu-role-tag">{roleLabel}</span>
                    </div>
                  </div>
                  <div className="node-profile-menu-links">
                    <Link
                      to="/node/profile"
                      className="node-menu-link"
                      role="menuitem"
                      onClick={() => setProfileDropdownOpen(false)}
                    >
                      <span>Account Settings</span>
                    </Link>
                    <Link
                      to="/node/wallet"
                      className="node-menu-link"
                      role="menuitem"
                      onClick={() => setProfileDropdownOpen(false)}
                    >
                      <span>Earnings &amp; Wallet</span>
                    </Link>
                    <Link
                      to="/node/session"
                      className="node-menu-link"
                      role="menuitem"
                      onClick={() => setProfileDropdownOpen(false)}
                    >
                      <span>Live Session</span>
                    </Link>
                  </div>
                  <div className="node-profile-menu-footer">
                    <button
                      type="button"
                      className="node-menu-logout-btn"
                      role="menuitem"
                      onClick={handleLogout}
                    >
                      <span>Sign Out</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        <section className="node-content">{children}</section>
      </main>
    </div>
  );
}

export default NodeLayout;
