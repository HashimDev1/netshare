import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  Store,
  ShoppingCart,
  RefreshCw,
  ReceiptText,
  SlidersHorizontal,
  Plus,
  Minus,
  Coins,
  Check,
} from "lucide-react";
import ClientLayout from "../../layouts/ClientLayout";
import NodeLayout from "../../layouts/NodeLayout";
import { useAuth } from "../../context/authState";
import { useCart } from "../../context/cartState";
import {
  createMarketplaceOrder,
  getMarketplaceProducts,
} from "../../api/marketplaceApi";
import { formatPkr } from "./marketplaceCartView";
import "./Marketplace.css";

function Marketplace() {
  const location = useLocation();
  const { user } = useAuth();
  const { addItem, itemCount } = useCart();
  const isNodeExperience =
    location.pathname.startsWith("/node/") || user?.role === "node_participant";
  const Layout = isNodeExperience ? NodeLayout : ClientLayout;
  const ordersPath = isNodeExperience ? "/node/orders" : "/client/orders";
  const cartPath = isNodeExperience ? "/node/cart" : "/client/cart";

  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [addingId, setAddingId] = useState("");
  const [buyingId, setBuyingId] = useState("");
  const [addedBannerId, setAddedBannerId] = useState("");
  const [message, setMessage] = useState({ type: "", text: "" });
  const [searchTerm, setSearchTerm] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [quantities, setQuantities] = useState({});
  const [openConfigId, setOpenConfigId] = useState("");
  const [configs, setConfigs] = useState({});

  const loadProducts = async () => {
    try {
      setLoading(true);
      const data = await getMarketplaceProducts({
        ...(searchTerm.trim() ? { search: searchTerm.trim() } : {}),
        ...(categoryFilter ? { category: categoryFilter } : {}),
      });
      setProducts(data.products || []);
    } catch (error) {
      setMessage({
        type: "error",
        text: error.response?.data?.message || "Failed to load marketplace catalog",
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void Promise.resolve().then(loadProducts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoryFilter]);

  const getQty = (product) => {
    if (product.allowsQuantity === false) return 1;
    return quantities[product._id] || 1;
  };

  const adjustQty = (product, delta) => {
    if (product.allowsQuantity === false) return;
    const cap = Math.min(Number(product.maxQuantity || 20), Number(product.stock || 1));
    setQuantities((prev) => ({
      ...prev,
      [product._id]: Math.max(1, Math.min(cap, (prev[product._id] || 1) + delta)),
    }));
  };

  const setConfigField = (productId, field, value) => {
    setConfigs((prev) => ({
      ...prev,
      [productId]: {
        ...(prev[productId] || {}),
        [field]: value,
      },
    }));
  };

  const handleAddToCart = async (product) => {
    try {
      setAddingId(product._id);
      setMessage({ type: "", text: "" });
      const rawConfig = configs[product._id];
      const hasConfig =
        rawConfig &&
        Object.values(rawConfig).some((v) => String(v || "").trim().length > 0);
      await addItem({
        productId: product._id,
        quantity: getQty(product),
        config: hasConfig ? rawConfig : null,
      });
      setAddedBannerId(product._id);
      setMessage({
        type: "success",
        text: `Added ${getQty(product)}x "${product.name}" to your shopping cart.`,
      });
      setTimeout(() => {
        setAddedBannerId((curr) => (curr === product._id ? "" : curr));
      }, 2200);
    } catch (error) {
      setMessage({
        type: "error",
        text: error.response?.data?.message || "Could not add item to cart",
      });
    } finally {
      setAddingId("");
    }
  };

  const handleRedeemCredits = async (product) => {
    const ok = window.confirm(
      `Redeem "${product.name}" immediately using ${product.requiredCredits} wallet credits?`
    );
    if (!ok) return;
    try {
      setBuyingId(product._id);
      setMessage({ type: "", text: "" });
      const data = await createMarketplaceOrder(product._id);
      const deliveredCount = data?.order?.deliveredItems?.length || 0;
      setMessage({
        type: "success",
        text:
          deliveredCount > 0
            ? `${data.message || "Order created"} — ${deliveredCount} voucher / login deliverable(s) assigned! View them in My Orders.`
            : data.message || "Marketplace credit order created successfully",
      });
      await loadProducts();
    } catch (error) {
      setMessage({
        type: "error",
        text: error.response?.data?.message || "Credit redemption failed",
      });
    } finally {
      setBuyingId("");
    }
  };

  return (
    <Layout pageTitle="Marketplace" pageSubtitle="">
      <div className="ps-market-page">
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">NetShare Service Marketplace</h1>
            <p className="ps-page-subtitle">
              Add distributed testing services, monitoring plans, and credit packs to your cart and pay securely in PKR via Safepay.
            </p>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <button type="button" onClick={loadProducts} className="ps-btn-dark">
              <RefreshCw size={14} />
              <span>Refresh</span>
            </button>
            <Link to={ordersPath} className="ps-btn-dark">
              <ReceiptText size={15} />
              <span>My Orders</span>
            </Link>
            <Link to={cartPath} className="ps-btn-white">
              <ShoppingCart size={15} />
              <span>Cart ({itemCount})</span>
            </Link>
          </div>
        </div>

        <div className="ps-market-toolbar">
          <form
            className="ps-market-search"
            onSubmit={(e) => {
              e.preventDefault();
              void loadProducts();
            }}
          >
            <input
              type="text"
              className="ps-input"
              placeholder="Search services or packages..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
            <button type="submit" className="ps-btn-dark">
              Search
            </button>
          </form>

          <select
            className="ps-input ps-market-cat-select"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            aria-label="Filter by category"
          >
            <option value="">All Categories</option>
            <option value="testing_service">Testing Service</option>
            <option value="monitoring_plan">Monitoring Plan</option>
            <option value="credit_pack">Credit Pack</option>
            <option value="subscription">Subscription</option>
            <option value="digital_tool">Digital Tool</option>
            <option value="software">Software</option>
            <option value="voucher">Voucher</option>
            <option value="other">Other</option>
          </select>
        </div>

        {message.text && (
          <div className={`ps-alert ${message.type === "error" ? "error" : "success"}`}>
            <span>{message.text}</span>
            {message.type === "success" && itemCount > 0 && (
              <Link to={cartPath} className="ps-btn-dark" style={{ height: 30, padding: "0 12px" }}>
                Go to Cart ({itemCount})
              </Link>
            )}
          </div>
        )}

        {loading ? (
          <div className="ps-loading-state">Loading marketplace offerings...</div>
        ) : products.length === 0 ? (
          <div className="ps-card ps-empty-market-card">
            <Store size={38} style={{ color: "#06b6d4", marginBottom: 12 }} />
            <h3 className="ps-card-title">No Marketplace Offerings</h3>
            <p className="ps-desc-text" style={{ maxWidth: 420, margin: "8px auto 0" }}>
              Services and digital packages will appear here once active in the catalog.
            </p>
          </div>
        ) : (
          <div className="ps-market-grid">
            {products.map((product) => {
              const qty = getQty(product);
              const unitPricePkr = product.pricePkr ?? product.requiredCredits ?? 0;
              const cfg = configs[product._id] || {};
              const showConfig = product.requiresTargetConfig || openConfigId === product._id;

              return (
                <div className="ps-card ps-product-card" key={product._id}>
                  <div>
                    <div className="ps-card-header-clean">
                      <span className="ps-meta-label">
                        {product.category?.replaceAll("_", " ") || "DIGITAL SERVICE"}
                      </span>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        {Number(product.availableDigitalStock || 0) > 0 && (
                          <span className="ps-stock-tag" style={{ color: "#5eead4" }}>
                            Instant Vault: {product.availableDigitalStock}
                          </span>
                        )}
                        <span className="ps-stock-tag">Stock: {product.stock}</span>
                      </div>
                    </div>

                    <h3 className="ps-card-title" style={{ marginTop: 8, fontSize: 18 }}>
                      {product.name}
                    </h3>

                    <p className="ps-desc-text" style={{ margin: "10px 0 16px", minHeight: 42 }}>
                      {product.description}
                    </p>

                    {(product.fulfillmentType === "task_service" || product.requiresTargetConfig) && (
                      <div className="ps-product-config-wrap">
                        {!product.requiresTargetConfig && (
                          <button
                            type="button"
                            className="ps-link-btn"
                            onClick={() =>
                              setOpenConfigId((curr) =>
                                curr === product._id ? "" : product._id
                              )
                            }
                          >
                            <SlidersHorizontal size={13} />
                            <span>
                              {showConfig
                                ? "Hide service configuration"
                                : "Configure target URL / region"}
                            </span>
                          </button>
                        )}
                        {showConfig && (
                          <div className="ps-product-config-fields">
                            <input
                              type="url"
                              className="ps-input"
                              placeholder="Target URL (https://example.com)"
                              value={cfg.targetUrl || ""}
                              onChange={(e) =>
                                setConfigField(product._id, "targetUrl", e.target.value)
                              }
                            />
                            <input
                              type="text"
                              className="ps-input"
                              placeholder="Target Region (e.g., Pakistan)"
                              value={cfg.targetRegion || ""}
                              onChange={(e) =>
                                setConfigField(product._id, "targetRegion", e.target.value)
                              }
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div>
                    <div className="ps-product-meta-row">
                      <div className="ps-product-cost">
                        <strong>{formatPkr(unitPricePkr)}</strong>
                        {product.requiredCredits > 0 && (
                          <small>({product.requiredCredits} credits)</small>
                        )}
                      </div>

                      {product.allowsQuantity !== false ? (
                        <div className="ps-qty-stepper" aria-label={`Quantity for ${product.name}`}>
                          <button
                            type="button"
                            onClick={() => adjustQty(product, -1)}
                            disabled={qty <= 1}
                            aria-label="Decrease quantity"
                          >
                            <Minus size={13} />
                          </button>
                          <span>{qty}</span>
                          <button
                            type="button"
                            onClick={() => adjustQty(product, 1)}
                            disabled={
                              qty >= Math.min(Number(product.maxQuantity || 20), Number(product.stock || 1))
                            }
                            aria-label="Increase quantity"
                          >
                            <Plus size={13} />
                          </button>
                        </div>
                      ) : (
                        <span className="ps-stock-tag">Fixed Qty: 1</span>
                      )}
                    </div>

                    <div className="ps-product-actions-stack">
                      <button
                        type="button"
                        onClick={() => handleAddToCart(product)}
                        disabled={addingId === product._id || product.stock <= 0}
                        className="ps-btn-white"
                        style={{ width: "100%", height: 42 }}
                      >
                        {addedBannerId === product._id ? (
                          <>
                            <Check size={15} />
                            <span>Added to Cart</span>
                          </>
                        ) : (
                          <>
                            <ShoppingCart size={15} />
                            <span>
                              {addingId === product._id
                                ? "Adding..."
                                : product.stock <= 0
                                ? "Out of Stock"
                                : `Add to Cart · ${formatPkr(unitPricePkr * qty)}`}
                            </span>
                          </>
                        )}
                      </button>

                      {product.requiredCredits > 0 && (
                        <button
                          type="button"
                          onClick={() => handleRedeemCredits(product)}
                          disabled={buyingId === product._id || product.stock <= 0}
                          className="ps-btn-dark"
                          style={{ width: "100%", height: 36, fontSize: 12 }}
                        >
                          <Coins size={13} />
                          <span>
                            {buyingId === product._id
                              ? "Redeeming..."
                              : `Redeem with ${product.requiredCredits} Credits`}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Layout>
  );
}

export default Marketplace;
