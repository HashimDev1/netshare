import { useEffect, useState } from "react";
import { Plus, RefreshCw, Store, Edit, ImageOff, Package, Tag, KeyRound, Trash2, X, Eye, EyeOff, Ban, CheckCircle } from "lucide-react";
import AdminLayout from "../../layouts/AdminLayout";
import AdminPagination from "./AdminPagination";
import {
  adminAddProductInventory,
  adminCreateMarketplaceProduct,
  adminDeleteProductInventoryItem,
  adminGetMarketplaceProducts,
  adminRevealProductInventoryItem,
  adminToggleProductInventoryStatus,
  adminUpdateMarketplaceProduct,
} from "../../api/marketplaceApi";
import "./MarketplaceProducts.css";

const emptyForm = {
  name: "",
  description: "",
  category: "testing_service",
  fulfillmentType: "digital_good",
  requiredCredits: "",
  pricePkr: "",
  creditGrant: "0",
  serviceType: "",
  allowsQuantity: true,
  maxQuantity: "20",
  requiresTargetConfig: false,
  commissionBps: "1500",
  deliveryInstructions: "",
  imageUrl: "",
  stock: "10",
  status: "active",
  isDemo: false,
};

const emptyVaultEntry = {
  deliveryType: "voucher_code",
  label: "",
  code: "",
  loginEmail: "",
  loginPassword: "",
  accessUrl: "",
  notes: "",
  expiryDate: "",
  licenseTerms: "",
};

function MarketplaceProducts() {
  const [products, setProducts] = useState([]);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [vaultProductId, setVaultProductId] = useState("");
  const [vaultForm, setVaultForm] = useState(emptyVaultEntry);
  const [bulkLines, setBulkLines] = useState("");
  const [bulkMode, setBulkMode] = useState(false);
  const [revealedVaultItems, setRevealedVaultItems] = useState({});
  const [vaultSaving, setVaultSaving] = useState(false);
  const newestProducts = [...products].sort(
    (a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)
  );
  const pageProducts = newestProducts.slice((page - 1) * pageSize, page * pageSize);

  const loadProducts = async () => {
    setPage(1);
    try {
      setLoading(true);
      const data = await adminGetMarketplaceProducts();
      setProducts(data.products || []);
    } catch (error) {
      setMessage(error.response?.data?.message || "Failed to load products");
    } finally {
      setLoading(false);
    }
  };

  const handleChange = (e) => {
    const { name, type, checked, value } = e.target;
    setForm((prev) => ({
      ...prev,
      [name]: type === "checkbox" ? checked : value,
    }));
  };

  const resetForm = () => {
    setForm(emptyForm);
    setEditingId("");
  };

  const handleEdit = (product) => {
    setEditingId(product._id);
    setForm({
      name: product.name || "",
      description: product.description || "",
      category: product.category || "other",
      fulfillmentType: product.fulfillmentType || "digital_good",
      requiredCredits: product.requiredCredits || "",
      pricePkr: product.pricePkr ?? "",
      creditGrant: product.creditGrant ?? "0",
      serviceType: product.serviceType || "",
      allowsQuantity: product.allowsQuantity !== false,
      maxQuantity: product.maxQuantity ?? "20",
      requiresTargetConfig: Boolean(product.requiresTargetConfig),
      commissionBps: product.commissionBps ?? "1500",
      deliveryInstructions: product.deliveryInstructions || "",
      imageUrl: product.imageUrl || "",
      stock: product.stock ?? "0",
      status: product.status || "active",
      isDemo: Boolean(product.isDemo),
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const openVault = (product) => {
    const defaultType =
      product.category === "subscription" || product.category === "digital_tool"
        ? "account_login"
        : product.category === "software"
          ? "license_key"
          : "voucher_code";
    setVaultProductId(product._id);
    setRevealedVaultItems({});
    setBulkLines("");
    setBulkMode(false);
    setVaultForm({
      ...emptyVaultEntry,
      deliveryType: defaultType,
      label: product.name || "",
      notes: product.deliveryInstructions || "",
    });
  };

  const activeVaultProduct = products.find((p) => p._id === vaultProductId) || null;

  const handleAddVaultEntry = async (e) => {
    e.preventDefault();
    if (!vaultProductId) return;
    try {
      setVaultSaving(true);
      setMessage("");
      let entries = [];
      if (bulkMode) {
        const lines = bulkLines
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        entries = lines.map((line, i) => {
          if (vaultForm.deliveryType === "account_login") {
            const [loginEmail = "", loginPassword = "", notes = vaultForm.notes] = line.split("|").map((s) => s.trim());
            return {
              ...vaultForm,
              label: vaultForm.label ? `${vaultForm.label} #${i + 1}` : `Account #${i + 1}`,
              loginEmail,
              loginPassword,
              notes,
            };
          }
          if (vaultForm.deliveryType === "access_link") {
            const [accessUrl = "", notes = vaultForm.notes] = line.split("|").map((s) => s.trim());
            return { ...vaultForm, accessUrl, notes };
          }
          const [code = "", notes = vaultForm.notes] = line.split("|").map((s) => s.trim());
          return { ...vaultForm, code, notes };
        });
      } else {
        entries = [vaultForm];
      }
      await adminAddProductInventory(vaultProductId, { entries });
      setMessage(`Added ${entries.length} entry(s) to encrypted Digital Vault.`);
      setBulkLines("");
      setVaultForm((prev) => ({
        ...emptyVaultEntry,
        deliveryType: prev.deliveryType,
        label: prev.label,
      }));
      await loadProducts();
    } catch (error) {
      setMessage(error.response?.data?.message || "Failed to add vault entry");
    } finally {
      setVaultSaving(false);
    }
  };

  const handleToggleVaultStatus = async (productId, entry) => {
    const nextStatus = entry.status === "disabled" ? "available" : "disabled";
    try {
      setVaultSaving(true);
      await adminToggleProductInventoryStatus(productId, entry._id, nextStatus);
      setMessage(`Vault item set to ${nextStatus}.`);
      await loadProducts();
    } catch (error) {
      setMessage(error.response?.data?.message || "Failed to update vault item status");
    } finally {
      setVaultSaving(false);
    }
  };

  const handleRevealVaultItem = async (productId, itemId) => {
    if (revealedVaultItems[itemId]) {
      setRevealedVaultItems((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
      return;
    }
    try {
      setVaultSaving(true);
      const data = await adminRevealProductInventoryItem(productId, itemId);
      if (data?.item) {
        setRevealedVaultItems((prev) => ({ ...prev, [itemId]: data.item }));
      }
    } catch (error) {
      setMessage(error.response?.data?.message || "Failed to reveal vault secret");
    } finally {
      setVaultSaving(false);
    }
  };

  const handleRemoveVaultEntry = async (productId, itemId) => {
    try {
      setVaultSaving(true);
      await adminDeleteProductInventoryItem(productId, itemId);
      setMessage("Removed unassigned vault item.");
      await loadProducts();
    } catch (error) {
      setMessage(error.response?.data?.message || "Failed to remove vault item");
    } finally {
      setVaultSaving(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    const payload = {
      ...form,
      requiredCredits: Number(form.requiredCredits),
      pricePkr: form.pricePkr !== "" ? Number(form.pricePkr) : undefined,
      creditGrant: Number(form.creditGrant || 0),
      maxQuantity: Number(form.maxQuantity || 20),
      commissionBps: Number(form.commissionBps || 1500),
      stock: Number(form.stock),
    };

    try {
      setSaving(true);
      setMessage("");

      if (editingId) {
        const data = await adminUpdateMarketplaceProduct(editingId, payload);
        setMessage(data.message || "Product updated successfully");
      } else {
        const data = await adminCreateMarketplaceProduct(payload);
        setMessage(data.message || "Product created successfully");
      }

      resetForm();
      await loadProducts();
    } catch (error) {
      setMessage(error.response?.data?.message || "Product save failed");
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    void Promise.resolve().then(loadProducts);
  }, []);

  return (
    <AdminLayout>
      <div className="admin-market-products">
        <div className="amp-header">
          <div>
            <span className="amp-eyebrow">CATALOG MANAGEMENT</span>
            <h2>Marketplace Services &amp; Products</h2>
            <p>Configure PKR pricing, credit packs, testing services, stock, and commission rules.</p>
          </div>

          <button type="button" onClick={loadProducts} disabled={loading}>
            <RefreshCw size={18} />
            {loading ? "Refreshing…" : "Refresh catalog"}
          </button>
        </div>

        {message && <div className="amp-message">{message}</div>}

        <form className="amp-form" onSubmit={handleSubmit}>
          <div className="amp-section-heading">
            <div className="amp-heading-icon"><Store size={18} /></div>
            <div>
              <h3>{editingId ? "Edit marketplace listing" : "Add a marketplace service / product"}</h3>
              <p>Set PKR price for Safepay checkout, credit cost, quantity behavior, and fulfillment mode.</p>
            </div>
            {editingId && <span className="amp-editing-badge">Editing listing</span>}
          </div>

          <div className="amp-grid">
            <label className="amp-field amp-field-wide">
              <span>Service / Product name</span>
              <input name="name" placeholder="e.g. Multi-Region Performance Suite (10 Runs)" value={form.name} onChange={handleChange} required />
            </label>
            <label className="amp-field">
              <span>Category</span>
              <select name="category" value={form.category} onChange={handleChange}>
                <option value="testing_service">Testing Service</option>
                <option value="monitoring_plan">Monitoring Plan</option>
                <option value="credit_pack">Credit Pack</option>
                <option value="subscription">Subscription</option>
                <option value="digital_tool">Digital Tool</option>
                <option value="voucher">Voucher</option>
                <option value="software">Software</option>
                <option value="other">Other</option>
              </select>
            </label>
            <label className="amp-field">
              <span>Fulfillment Type</span>
              <select name="fulfillmentType" value={form.fulfillmentType} onChange={handleChange}>
                <option value="digital_good">Digital Good / Package</option>
                <option value="credit_topup">Wallet Credit Pack (PKR -&gt; Credits)</option>
                <option value="task_service">Automated Task Service</option>
                <option value="monitor_service">Monitoring Plan</option>
              </select>
            </label>
            <label className="amp-field">
              <span>Price (PKR · Safepay)</span>
              <input name="pricePkr" type="number" min="1" placeholder="e.g. 1500" value={form.pricePkr} onChange={handleChange} />
            </label>
            <label className="amp-field">
              <span>Price in credits</span>
              <input name="requiredCredits" type="number" min="1" placeholder="e.g. 500" value={form.requiredCredits} onChange={handleChange} required />
            </label>
            <label className="amp-field">
              <span>Credits Granted (if Credit Pack)</span>
              <input name="creditGrant" type="number" min="0" placeholder="e.g. 500" value={form.creditGrant} onChange={handleChange} />
            </label>
            <label className="amp-field">
              <span>Commission (BPS · 1500 = 15%)</span>
              <input name="commissionBps" type="number" min="0" max="10000" value={form.commissionBps} onChange={handleChange} />
            </label>
            <label className="amp-field">
              <span>Available stock</span>
              <input name="stock" type="number" min="0" placeholder="e.g. 10" value={form.stock} onChange={handleChange} required />
            </label>
            <label className="amp-field">
              <span>Max Quantity per Line</span>
              <input name="maxQuantity" type="number" min="1" max="100" value={form.maxQuantity} onChange={handleChange} />
            </label>
            <label className="amp-field">
              <span>Service Type (if task)</span>
              <select name="serviceType" value={form.serviceType} onChange={handleChange}>
                <option value="">None</option>
                <option value="performance_testing">performance_testing</option>
                <option value="accessibility_testing">accessibility_testing</option>
                <option value="localization_testing">localization_testing</option>
                <option value="PUBLIC_DATA_FETCH">PUBLIC_DATA_FETCH</option>
                <option value="BROWSER_PAGE_INSPECT">BROWSER_PAGE_INSPECT</option>
                <option value="SSL_CERTIFICATE_CHECK">SSL_CERTIFICATE_CHECK</option>
                <option value="SSL_CERTIFICATE_MONITOR">SSL_CERTIFICATE_MONITOR</option>
              </select>
            </label>
            <label className="amp-field">
              <span>Listing status</span>
              <select name="status" value={form.status} onChange={handleChange}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </label>
            <label className="amp-field amp-field-wide">
              <span>Image URL <small>Optional</small></span>
              <input name="imageUrl" type="url" placeholder="https://example.com/product-image.png" value={form.imageUrl} onChange={handleChange} />
            </label>
            <label className="amp-field" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <input name="allowsQuantity" type="checkbox" checked={Boolean(form.allowsQuantity)} onChange={handleChange} />
              <span>Allow Quantity Adjustment</span>
            </label>
            <label className="amp-field" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <input name="requiresTargetConfig" type="checkbox" checked={Boolean(form.requiresTargetConfig)} onChange={handleChange} />
              <span>Require Target URL &amp; Region Config</span>
            </label>
            <label className="amp-field" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <input name="isDemo" type="checkbox" checked={Boolean(form.isDemo)} onChange={handleChange} />
              <span>Demo / Sandbox Test Product</span>
            </label>
          </div>

          <label className="amp-field amp-description-field">
            <span>Description</span>
            <textarea name="description" placeholder="Describe what customers receive with this product or service." value={form.description} onChange={handleChange} required />
          </label>

          <label className="amp-field amp-description-field">
            <span>Default Delivery / Redemption Instructions <small>Optional</small></span>
            <textarea name="deliveryInstructions" placeholder="Shown to buyer alongside delivered voucher codes or login credentials (e.g. Redeem at URL...)" value={form.deliveryInstructions} onChange={handleChange} />
          </label>

          <div className="amp-actions">
            <button type="submit" disabled={saving}>
              <Plus size={18} />
              {saving ? "Saving…" : editingId ? "Save changes" : "Create listing"}
            </button>

            {editingId && (
              <button type="button" className="amp-cancel" onClick={resetForm}>
                Cancel Edit
              </button>
            )}
          </div>
        </form>

        <div className="amp-list-heading">
          <div>
            <h3>Catalog listings</h3>
            <p>{products.length} {products.length === 1 ? "listing" : "listings"} in the catalog</p>
          </div>
          {!loading && products.length > 0 && <AdminPagination page={page} pageSize={pageSize} total={products.length} onPageChange={setPage} onPageSizeChange={setPageSize} />}
        </div>
        {loading ? (
          <div className="amp-empty">Loading products...</div>
        ) : products.length === 0 ? (
          <div className="amp-empty"><Store size={22} /><strong>Your catalog is empty</strong><span>Create a service or product above.</span></div>
        ) : (
          <div className="amp-product-grid">
            {pageProducts.map((product) => (
              <div className="amp-card" key={product._id}>
                <div className="amp-card-visual">
                  {product.imageUrl ? <img src={product.imageUrl} alt="" loading="lazy" onError={(event) => { event.currentTarget.style.display = "none"; }} /> : <ImageOff size={22} />}
                  <span className={`amp-status ${product.status === "active" ? "is-active" : "is-inactive"}`}>{product.status || "active"}</span>
                </div>
                <div className="amp-card-content">
                  <div className="amp-card-title-row">
                    <span className="amp-category"><Tag size={12} />{product.category?.replaceAll("_", " ") || "Other"}</span>
                    {product.isDemo && <span className="amp-status is-inactive" style={{ marginLeft: 8 }}>DEMO</span>}
                  </div>
                  <h3>{product.name}</h3>
                  <p>{product.description}</p>
                  <div className="amp-card-details">
                    <div><span>PKR / Credits</span><strong>Rs. {Number(product.pricePkr ?? product.requiredCredits ?? 0).toLocaleString()} PKR · <small>{product.requiredCredits} credits</small></strong></div>
                    <div><span>Stock / Vault</span><strong><Package size={14} />{product.stock ?? 0} · Vault {product.availableDigitalStock ?? 0}</strong></div>
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button type="button" onClick={() => handleEdit(product)}><Edit size={16} />Edit listing</button>
                    <button type="button" onClick={() => openVault(product)}><KeyRound size={16} />Digital Vault</button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {activeVaultProduct && (
          <div
            style={{
              position: "fixed",
              inset: 0,
              background: "rgba(0,0,0,0.72)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              zIndex: 1000,
              padding: 16,
            }}
          >
            <div
              style={{
                background: "#14171c",
                border: "1px solid #2a313c",
                borderRadius: 14,
                maxWidth: 720,
                width: "100%",
                maxHeight: "90vh",
                overflowY: "auto",
                padding: 22,
                display: "grid",
                gap: 16,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div>
                  <h3 style={{ margin: 0, color: "#ffffff" }}>
                    Digital Vault — {activeVaultProduct.name}
                  </h3>
                  <small style={{ color: "#94a3b8" }}>
                    Stocked voucher codes or account logins here are assigned automatically on checkout completion.
                  </small>
                </div>
                <button type="button" onClick={() => setVaultProductId("")} aria-label="Close vault">
                  <X size={18} />
                </button>
              </div>

              <form onSubmit={handleAddVaultEntry} style={{ display: "grid", gap: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  <span style={{ fontSize: 12, color: "#94a3b8" }}>
                    Summary: Available {activeVaultProduct.inventorySummary?.available ?? activeVaultProduct.availableDigitalStock ?? 0} · Assigned {activeVaultProduct.inventorySummary?.assigned ?? 0} · Disabled {activeVaultProduct.inventorySummary?.disabled ?? 0}
                  </span>
                  <button
                    type="button"
                    onClick={() => setBulkMode((v) => !v)}
                    style={{ fontSize: 12 }}
                  >
                    {bulkMode ? "Switch to Single Entry" : "Bulk Import (Multiple Lines)"}
                  </button>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 10 }}>
                  <label className="amp-field">
                    <span>Deliverable Type</span>
                    <select
                      value={vaultForm.deliveryType}
                      onChange={(e) => setVaultForm((p) => ({ ...p, deliveryType: e.target.value }))}
                    >
                      <option value="voucher_code">Voucher / Gift Code</option>
                      <option value="account_login">Account Login (Email + Password)</option>
                      <option value="license_key">License Key</option>
                      <option value="access_link">Access / Activation Link</option>
                    </select>
                  </label>
                  <label className="amp-field">
                    <span>Label</span>
                    <input
                      value={vaultForm.label}
                      onChange={(e) => setVaultForm((p) => ({ ...p, label: e.target.value }))}
                      placeholder="e.g. Google Play 1500 PKR Code"
                    />
                  </label>
                  <label className="amp-field">
                    <span>Expiry Date <small>(Optional)</small></span>
                    <input
                      type="date"
                      value={vaultForm.expiryDate}
                      onChange={(e) => setVaultForm((p) => ({ ...p, expiryDate: e.target.value }))}
                    />
                  </label>
                  <label className="amp-field">
                    <span>License Terms <small>(Optional)</small></span>
                    <input
                      value={vaultForm.licenseTerms}
                      onChange={(e) => setVaultForm((p) => ({ ...p, licenseTerms: e.target.value }))}
                      placeholder="e.g. Single user, 30 days"
                    />
                  </label>

                  {!bulkMode && (
                    <>
                      <label className="amp-field">
                        <span>Voucher / License Code</span>
                        <input
                          value={vaultForm.code}
                          onChange={(e) => setVaultForm((p) => ({ ...p, code: e.target.value }))}
                          placeholder="e.g. XXXX-YYYY-ZZZZ"
                        />
                      </label>
                      <label className="amp-field">
                        <span>Login Email / Username</span>
                        <input
                          value={vaultForm.loginEmail}
                          onChange={(e) => setVaultForm((p) => ({ ...p, loginEmail: e.target.value }))}
                          placeholder="e.g. account@example.com"
                        />
                      </label>
                      <label className="amp-field">
                        <span>Password / PIN</span>
                        <input
                          type="password"
                          value={vaultForm.loginPassword}
                          onChange={(e) => setVaultForm((p) => ({ ...p, loginPassword: e.target.value }))}
                          placeholder="Account password or PIN"
                        />
                      </label>
                      <label className="amp-field">
                        <span>Redemption / Access URL</span>
                        <input
                          type="url"
                          value={vaultForm.accessUrl}
                          onChange={(e) => setVaultForm((p) => ({ ...p, accessUrl: e.target.value }))}
                          placeholder="https://..."
                        />
                      </label>
                    </>
                  )}
                </div>

                {bulkMode && (
                  <label className="amp-field">
                    <span>
                      {vaultForm.deliveryType === "account_login"
                        ? "One account per line: email|password|optional_notes"
                        : "One code or URL per line (optional: value|notes)"}
                    </span>
                    <textarea
                      rows={4}
                      value={bulkLines}
                      onChange={(e) => setBulkLines(e.target.value)}
                      placeholder={
                        vaultForm.deliveryType === "account_login"
                          ? "user1@example.com|Secret123|Region US\nuser2@example.com|Secret456|Region US"
                          : "CODE-1111-2222\nCODE-3333-4444"
                      }
                    />
                  </label>
                )}

                <label className="amp-field">
                  <span>Instructions / Notes</span>
                  <input
                    value={vaultForm.notes}
                    onChange={(e) => setVaultForm((p) => ({ ...p, notes: e.target.value }))}
                    placeholder="Redemption instructions or plan expiry note"
                  />
                </label>
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button type="submit" disabled={vaultSaving}>
                    <Plus size={15} /> {vaultSaving ? "Encrypting & Saving..." : bulkMode ? "Bulk Import to Vault" : "Add to Digital Vault"}
                  </button>
                </div>
              </form>

              <div style={{ display: "grid", gap: 8 }}>
                <strong style={{ color: "#ffffff", fontSize: 13 }}>
                  Stocked Entries ({(activeVaultProduct.digitalInventory || []).length}) — Encrypted at Rest
                </strong>
                {(activeVaultProduct.digitalInventory || []).length === 0 ? (
                  <p style={{ color: "#94a3b8", fontSize: 12.5, margin: 0 }}>
                    No pre-stocked codes or logins yet. Orders for this item will await manual Admin delivery unless stocked here.
                  </p>
                ) : (
                  (activeVaultProduct.digitalInventory || []).map((entry) => {
                    const revealed = revealedVaultItems[entry._id] || null;
                    const codeText = revealed?.code || entry.codeMasked || "";
                    const pwText = revealed?.loginPassword || entry.loginPasswordMasked || "";
                    return (
                      <div
                        key={entry._id}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 10,
                          padding: 10,
                          borderRadius: 8,
                          border: "1px solid #262b33",
                          background: "#0e1116",
                          fontSize: 12,
                          flexWrap: "wrap",
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <strong style={{ color: "#ffffff" }}>
                            [{entry.status}] {entry.label || activeVaultProduct.name} ({entry.deliveryType}){entry.isDemo ? " · DEMO" : ""}
                          </strong>
                          <div style={{ color: "#94a3b8", wordBreak: "break-all" }}>
                            {codeText ? `Code: ${codeText} ` : ""}
                            {entry.loginEmail ? `Login: ${entry.loginEmail} ` : ""}
                            {pwText ? `Pass: ${pwText} ` : ""}
                            {entry.accessUrl ? `URL: ${entry.accessUrl}` : ""}
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          {(entry.hasCode || entry.hasPassword) && (
                            <button
                              type="button"
                              disabled={vaultSaving}
                              onClick={() => handleRevealVaultItem(activeVaultProduct._id, entry._id)}
                            >
                              {revealed ? <EyeOff size={14} /> : <Eye size={14} />} {revealed ? "Hide" : "Reveal"}
                            </button>
                          )}
                          {entry.status !== "assigned" && (
                            <button
                              type="button"
                              disabled={vaultSaving}
                              onClick={() => handleToggleVaultStatus(activeVaultProduct._id, entry)}
                            >
                              {entry.status === "disabled" ? <CheckCircle size={14} /> : <Ban size={14} />}
                              {entry.status === "disabled" ? "Enable" : "Disable"}
                            </button>
                          )}
                          {entry.status !== "assigned" && (
                            <button
                              type="button"
                              disabled={vaultSaving}
                              onClick={() => handleRemoveVaultEntry(activeVaultProduct._id, entry._id)}
                            >
                              <Trash2 size={14} /> Remove
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}

export default MarketplaceProducts;
