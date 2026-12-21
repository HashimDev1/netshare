import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Clock, GitCompare, Globe, Play, Plus, Server, SlidersHorizontal, X } from "lucide-react";
import { createIntelligenceProject, suggestMatchingProjects } from "../../api/intelligenceApi";
import { useRegionAvailability } from "../../hooks/useRegionAvailability";
import { formatRegionOptionLabel, pickLiveTargetRegion } from "../../utils/regionOptions";
import {
  buildInvestigationPlanRoute,
  extractIntelligenceApiError,
  validateResearchProjectForm,
} from "../../pages/client/intelligenceView";

const COMPOSER_MODES = [
  { id: "research", label: "Research", icon: Globe },
  { id: "compare", label: "Compare", icon: GitCompare },
  { id: "monitor", label: "Monitor", icon: Clock },
  { id: "inspect", label: "Inspect", icon: Server },
];

export default function NewInvestigationModal({
  open,
  onClose,
  initialStartUrl = "",
  existingProjects = [],
}) {
  const navigate = useNavigate();
  const { regions: liveRegions, loading: regionsLoading } = useRegionAvailability();

  const [mode, setMode] = useState("research");
  const [showLimits, setShowLimits] = useState(false);
  const [compareUrls, setCompareUrls] = useState(["", ""]);
  const [selectedCompareIds, setSelectedCompareIds] = useState([]);
  const [monitorService, setMonitorService] = useState("uptime");
  const [monitorIntervalMinutes, setMonitorIntervalMinutes] = useState(60);
  const [monitorMaxRuns, setMonitorMaxRuns] = useState(24);
  const [monitorCreditBudget, setMonitorCreditBudget] = useState(120);
  const [inspectService, setInspectService] = useState("PUBLIC_DATA_FETCH");
  const [suggestedMatches, setSuggestedMatches] = useState([]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");

  const [form, setForm] = useState({
    title: "",
    objective: "",
    startUrl: initialStartUrl,
    researchMode: "objective_research",
    seedUrlsText: "",
    requestedInfoText: "",
    discoverSitemap: false,
    targetRegion: "",
    collectionMode: "controlled",
    crawlDepth: 2,
    maxPages: 10,
    maxPageBytes: 1048576,
    maxCreditBudget: 120,
    allowedDomainsText: "",
  });

  const effectiveTargetRegion = useMemo(
    () => form.targetRegion || pickLiveTargetRegion(liveRegions, "", { cloudSupported: true }) || (liveRegions?.[0]?.countryName || "Cloud"),
    [form.targetRegion, liveRegions]
  );

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === "Escape" && !creating) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, creating, onClose]);

  useEffect(() => {
    if (!open) return undefined;
    const obj = form.objective.trim();
    const url = form.startUrl.trim();
    const timer = setTimeout(() => {
      if (obj.length < 10 && !url) {
        setSuggestedMatches([]);
        return;
      }
      suggestMatchingProjects({ objective: obj, url })
        .then((res) => setSuggestedMatches(Array.isArray(res?.matches) ? res.matches : []))
        .catch(() => setSuggestedMatches([]));
    }, obj.length < 10 && !url ? 0 : 450);
    return () => clearTimeout(timer);
  }, [open, form.objective, form.startUrl]);

  if (!open) return null;

  const toggleCompareProject = (projectId) => {
    setSelectedCompareIds((prev) =>
      prev.includes(projectId) ? prev.filter((id) => id !== projectId) : [...prev, projectId].slice(0, 6)
    );
  };

  const launchProjectCreation = async (frequencyOverride = null) => {
    const cleanObjective = form.objective.trim();
    const parsedSeeds = form.researchMode === "multi_url"
      ? form.seedUrlsText.split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean)
      : [];
    const cleanUrl = form.startUrl.trim() || parsedSeeds[0] || "";
    const resolvedTitle = form.title.trim() || (cleanObjective.slice(0, 64) || "Research Project");
    const regionValue = effectiveTargetRegion || "Cloud";

    const payload = {
      title: resolvedTitle,
      objective: cleanObjective,
      startUrl: cleanUrl,
      researchMode: form.researchMode,
      seedUrls: form.researchMode === "multi_url" ? parsedSeeds : (cleanUrl ? [cleanUrl] : []),
      requestedInfo: form.requestedInfoText.split(",").map((s) => s.trim()).filter(Boolean),
      discoverSitemap: form.discoverSitemap === true,
      targetRegion: regionValue,
      collectionMode: form.collectionMode,
      crawlDepth: form.researchMode === "single_page" ? 0 : Number(form.crawlDepth),
      maxPages: form.researchMode === "single_page" ? 1 : Number(form.maxPages),
      maxPageBytes: Number(form.maxPageBytes),
      maxCreditBudget: Number(form.maxCreditBudget),
      allowedDomains: form.allowedDomainsText.split(",").map((s) => s.trim()).filter(Boolean),
      excludedPatterns: [],
      collectionFrequencyMinutes: frequencyOverride !== null ? frequencyOverride : null,
      autoApproveEnabled: false,
      autoApproveLimitCredits: 15,
    };

    const validationError = validateResearchProjectForm(payload);
    if (validationError) {
      setError(validationError);
      return;
    }

    setCreating(true);
    setError("");
    try {
      const res = await createIntelligenceProject(payload);
      onClose();
      navigate(`/client/intelligence/projects/${res.project._id}`);
    } catch (err) {
      setError(extractIntelligenceApiError(err, "Failed to create intelligence project."));
    } finally {
      setCreating(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");

    const parsedSeeds = form.seedUrlsText.split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean);
    const plan = buildInvestigationPlanRoute({
      mode,
      researchMode: form.researchMode,
      objective: form.objective,
      startUrl: form.startUrl,
      seedUrls: parsedSeeds,
      compareUrls,
      selectedProjectIds: selectedCompareIds,
      targetRegion: effectiveTargetRegion,
      monitorService,
      monitorIntervalMinutes,
      monitorMaxRuns,
      monitorCreditBudget,
      inspectService,
    });

    if (plan.error) {
      setError(plan.error);
      return;
    }

    if (plan.kind === "create_project") {
      await launchProjectCreation(plan.frequencyMinutes);
      return;
    }

    onClose();
    if (plan.kind === "agent") {
      navigate(plan.to, {
        state: { startNewSession: true, autoSendPrompt: plan.prompt },
      });
      return;
    }

    if (plan.kind === "navigate") {
      navigate(plan.to);
    }
  };

  return (
    <div
      className="ns-import-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ns-new-project-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !creating) onClose();
      }}
    >
      <div className="ns-import-modal ns-create-modal">
        <div className="ns-create-modal-head">
          <div>
            <h2 id="ns-new-project-title" style={{ margin: 0, fontSize: "1.1rem", fontWeight: 650, color: "var(--ps-text-primary)" }}>
              New Intelligence Project
            </h2>
            <p style={{ margin: "4px 0 0", fontSize: "0.82rem", color: "var(--ps-text-secondary)" }}>
              Configure a research project, comparison, monitor, or site inspection.
            </p>
          </div>
          <button
            type="button"
            className="ns-llm-icon-btn"
            aria-label="Close modal"
            disabled={creating}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="ns-create-modal-form">
          {error && (
            <div className="ps-alert error" role="alert" style={{ marginBottom: 0 }}>
              <span>{error}</span>
            </div>
          )}

          <div className="ns-composer-mode-bar" role="tablist" aria-label="Project workflow mode">
            {COMPOSER_MODES.map((m) => {
              const ModeIcon = m.icon;
              const active = mode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`ns-composer-mode-btn ${active ? "active" : ""}`}
                  onClick={() => {
                    setMode(m.id);
                    setError("");
                  }}
                >
                  <ModeIcon size={14} />
                  <span>{m.label}</span>
                </button>
              );
            })}
          </div>

          {mode === "research" && (
            <div className="ns-modal-field">
              <label htmlFor="ns-project-title">Project Title (optional)</label>
              <input
                id="ns-project-title"
                className="ns-ai-input"
                placeholder="e.g., Competitor Pricing Q4"
                value={form.title}
                onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
              />
            </div>
          )}

          {(mode === "research" || mode === "compare" || (mode === "inspect" && inspectService === "AI_DIAGNOSTIC")) && (
            <div className="ns-modal-field">
              <label htmlFor="ns-project-objective">Research Objective</label>
              <textarea
                id="ns-project-objective"
                className="ns-ai-textarea"
                rows={3}
                placeholder="Describe what you want to investigate or compare..."
                value={form.objective}
                onChange={(e) => setForm((p) => ({ ...p, objective: e.target.value }))}
              />
            </div>
          )}

          {mode === "research" && (
            <>
              <div className="ns-modal-field">
                <label>Collection Mode</label>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {[
                    { id: "single_page", label: "Single Page", maxPages: 1, crawlDepth: 0 },
                    { id: "multi_url", label: "Multiple URLs", maxPages: 10, crawlDepth: 0 },
                    { id: "objective_research", label: "Objective Crawl", maxPages: 10, crawlDepth: 2 },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`ps-filter-pill-btn ${form.researchMode === opt.id ? "active" : ""}`}
                      onClick={() => setForm((p) => ({
                        ...p,
                        researchMode: opt.id,
                        maxPages: opt.id === "single_page" ? 1 : Math.max(2, p.maxPages || opt.maxPages),
                        crawlDepth: opt.crawlDepth,
                      }))}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {form.researchMode === "multi_url" ? (
                <div className="ns-modal-field">
                  <label htmlFor="ns-research-seed-urls">Starting URLs (one per line or comma-separated)</label>
                  <textarea
                    id="ns-research-seed-urls"
                    className="ns-ai-textarea"
                    rows={3}
                    placeholder={"https://example.com/pricing\nhttps://example.com/docs"}
                    value={form.seedUrlsText}
                    onChange={(e) => setForm((p) => ({ ...p, seedUrlsText: e.target.value }))}
                  />
                </div>
              ) : (
                <div className="ns-mode-grid">
                  <div className="ns-modal-field">
                    <label htmlFor="ns-research-url">Starting URL {form.researchMode === "objective_research" ? "(seed)" : "(page)"}</label>
                    <input
                      id="ns-research-url"
                      type="url"
                      className="ns-ai-input"
                      placeholder="https://example.com"
                      value={form.startUrl}
                      onChange={(e) => setForm((p) => ({ ...p, startUrl: e.target.value }))}
                    />
                  </div>
                  <div className="ns-modal-field">
                    <label htmlFor="ns-research-region">Execution Region</label>
                    <select
                      id="ns-research-region"
                      className="ns-ai-select"
                      value={effectiveTargetRegion}
                      onChange={(e) => setForm((p) => ({ ...p, targetRegion: e.target.value }))}
                      disabled={regionsLoading}
                    >
                      <option value="">{regionsLoading ? "Checking regions..." : "Auto / Available region"}</option>
                      <option value="Cloud">NetShare Cloud (Direct Server)</option>
                      {(liveRegions || []).map((c) => (
                        <option key={c.countryCode || c.countryName} value={c.countryName || c.region}>
                          {formatRegionOptionLabel(c)}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {form.researchMode === "multi_url" && (
                <div className="ns-modal-field">
                  <label htmlFor="ns-research-region-multi">Execution Region</label>
                  <select
                    id="ns-research-region-multi"
                    className="ns-ai-select"
                    value={effectiveTargetRegion}
                    onChange={(e) => setForm((p) => ({ ...p, targetRegion: e.target.value }))}
                    disabled={regionsLoading}
                  >
                    <option value="">{regionsLoading ? "Checking regions..." : "Auto / Available region"}</option>
                      <option value="Cloud">NetShare Cloud (Direct Server)</option>
                    {(liveRegions || []).map((c) => (
                      <option key={c.countryCode || c.countryName} value={c.countryName || c.region}>
                        {formatRegionOptionLabel(c)}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="ns-modal-field">
                <label htmlFor="ns-research-requested">Requested Information (optional comma tags)</label>
                <input
                  id="ns-research-requested"
                  className="ns-ai-input"
                  placeholder="pricing, API limits, release notes, contacts"
                  value={form.requestedInfoText}
                  onChange={(e) => setForm((p) => ({ ...p, requestedInfoText: e.target.value }))}
                />
              </div>
            </>
          )}

          {mode === "compare" && (
            <div className="ns-modal-stack">
              <div className="ns-modal-field">
                <label>Source URLs to Compare</label>
                <div className="ns-compare-urls">
                  {compareUrls.map((urlVal, idx) => (
                    <div key={idx} className="ns-compare-url-row">
                      <input
                        type="url"
                        className="ns-ai-input"
                        placeholder={`https://source-${idx + 1}.example.com`}
                        value={urlVal}
                        onChange={(e) => {
                          const next = [...compareUrls];
                          next[idx] = e.target.value;
                          setCompareUrls(next);
                        }}
                      />
                      {compareUrls.length > 2 && (
                        <button
                          type="button"
                          className="ns-ai-btn secondary sm"
                          aria-label="Remove source URL"
                          onClick={() => setCompareUrls((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          <X size={13} />
                        </button>
                      )}
                    </div>
                  ))}
                  {compareUrls.length < 5 && (
                    <div>
                      <button
                        type="button"
                        className="ns-ai-btn secondary sm"
                        onClick={() => setCompareUrls((prev) => [...prev, ""])}
                      >
                        <Plus size={13} /> Add URL
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {existingProjects.length > 0 && (
                <div className="ns-modal-field">
                  <label>Include Existing Projects</label>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {existingProjects.slice(0, 6).map((p) => {
                      const selected = selectedCompareIds.includes(p._id);
                      return (
                        <button
                          key={p._id}
                          type="button"
                          className={`ps-filter-pill-btn ${selected ? "active" : ""}`}
                          onClick={() => toggleCompareProject(p._id)}
                        >
                          {p.title}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {mode === "monitor" && (
            <div className="ns-mode-grid">
              <div className="ns-modal-field">
                <label>Monitoring Type</label>
                <select
                  className="ns-ai-select"
                  value={monitorService}
                  onChange={(e) => setMonitorService(e.target.value)}
                >
                  <option value="uptime">Regional Uptime</option>
                  <option value="content_change">Content Change Monitoring</option>
                  <option value="ecommerce">E-commerce Price &amp; Stock</option>
                  <option value="ssl">SSL Certificate Expiry &amp; Trust</option>
                  <option value="scheduled_research">Scheduled Web Research Project</option>
                </select>
              </div>
              <div className="ns-modal-field">
                <label>Target Website URL</label>
                <input
                  type="url"
                  className="ns-ai-input"
                  placeholder="https://example.com"
                  value={form.startUrl}
                  onChange={(e) => setForm((p) => ({ ...p, startUrl: e.target.value }))}
                />
              </div>
              <div className="ns-modal-field">
                <label>Check Frequency</label>
                <select
                  className="ns-ai-select"
                  value={monitorIntervalMinutes}
                  onChange={(e) => setMonitorIntervalMinutes(Number(e.target.value))}
                >
                  <option value={15}>Every 15 minutes</option>
                  <option value={30}>Every 30 minutes</option>
                  <option value={60}>Hourly</option>
                  <option value={360}>Every 6 hours</option>
                  <option value={1440}>Daily</option>
                </select>
              </div>
              <div className="ns-modal-field">
                <label>Execution Region</label>
                <select
                  className="ns-ai-select"
                  value={effectiveTargetRegion}
                  onChange={(e) => setForm((p) => ({ ...p, targetRegion: e.target.value }))}
                  disabled={regionsLoading}
                >
                  <option value="">{regionsLoading ? "Checking regions..." : "Auto / Available region"}</option>
                      <option value="Cloud">NetShare Cloud (Direct Server)</option>
                  {(liveRegions || []).map((c) => (
                    <option key={c.countryCode || c.countryName} value={c.countryName || c.region}>
                      {formatRegionOptionLabel(c)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="ns-modal-field">
                <label>Max Checks</label>
                <input
                  type="number"
                  min={5}
                  max={200}
                  className="ns-ai-input"
                  value={monitorMaxRuns}
                  onChange={(e) => setMonitorMaxRuns(Number(e.target.value))}
                />
              </div>
              <div className="ns-modal-field">
                <label>Credit Cap</label>
                <input
                  type="number"
                  min={10}
                  max={50000}
                  className="ns-ai-input"
                  value={monitorCreditBudget}
                  onChange={(e) => setMonitorCreditBudget(Number(e.target.value))}
                />
              </div>
            </div>
          )}

          {mode === "inspect" && (
            <div className="ns-mode-grid">
              <div className="ns-modal-field">
                <label>Inspection Focus</label>
                <select
                  className="ns-ai-select"
                  value={inspectService}
                  onChange={(e) => setInspectService(e.target.value)}
                >
                  <option value="PUBLIC_DATA_FETCH">Public Data &amp; Page Structure</option>
                  <option value="SSL_CERTIFICATE_CHECK">SSL Certificate Health</option>
                  <option value="performance_testing">Performance &amp; Core Vitals</option>
                  <option value="accessibility_testing">Accessibility Audit</option>
                  <option value="localization_testing">Regional Localization</option>
                  <option value="AI_DIAGNOSTIC">AI Agent Multi-Signal Diagnosis</option>
                </select>
              </div>
              <div className="ns-modal-field">
                <label>Target URL</label>
                <input
                  type="url"
                  className="ns-ai-input"
                  placeholder="https://example.com"
                  value={form.startUrl}
                  onChange={(e) => setForm((p) => ({ ...p, startUrl: e.target.value }))}
                />
              </div>
              <div className="ns-modal-field">
                <label>Execution Region</label>
                <select
                  className="ns-ai-select"
                  value={effectiveTargetRegion}
                  onChange={(e) => setForm((p) => ({ ...p, targetRegion: e.target.value }))}
                  disabled={regionsLoading}
                >
                  <option value="">{regionsLoading ? "Checking regions..." : "Auto / Available region"}</option>
                      <option value="Cloud">NetShare Cloud (Direct Server)</option>
                  {(liveRegions || []).map((c) => (
                    <option key={c.countryCode || c.countryName} value={c.countryName || c.region}>
                      {formatRegionOptionLabel(c)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {mode === "research" && Boolean(form.startUrl.trim() || form.seedUrlsText.trim()) && (
            <div>
              <button
                type="button"
                className="ns-ai-btn secondary sm"
                onClick={() => setShowLimits((v) => !v)}
                aria-expanded={showLimits}
              >
                <SlidersHorizontal size={13} />
                <span>{showLimits ? "Hide Research Limits" : "Research Limits"}</span>
              </button>

              {showLimits && (
                <div className="ns-ai-advanced-grid" style={{ marginTop: 12 }}>
                  <div className="ns-modal-field">
                    <label>Authorization Mode</label>
                    <select
                      className="ns-ai-select"
                      value={form.collectionMode}
                      onChange={(e) => setForm((p) => ({ ...p, collectionMode: e.target.value }))}
                    >
                      <option value="controlled">Approval Gate</option>
                      <option value="automatic">Automatic Crawl</option>
                    </select>
                  </div>
                  <div className="ns-modal-field">
                    <label>Credit Budget Cap</label>
                    <input
                      type="number"
                      min={1}
                      max={100000}
                      className="ns-ai-input"
                      value={form.maxCreditBudget}
                      onChange={(e) => setForm((p) => ({ ...p, maxCreditBudget: e.target.value }))}
                    />
                  </div>
                  <div className="ns-modal-field">
                    <label>Crawl Depth (0–10)</label>
                    <input
                      type="number"
                      min={0}
                      max={10}
                      className="ns-ai-input"
                      value={form.crawlDepth}
                      onChange={(e) => setForm((p) => ({ ...p, crawlDepth: e.target.value }))}
                    />
                  </div>
                  <div className="ns-modal-field">
                    <label>Max Pages (1–100)</label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      className="ns-ai-input"
                      value={form.maxPages}
                      onChange={(e) => setForm((p) => ({ ...p, maxPages: e.target.value }))}
                    />
                  </div>
                  <div className="ns-modal-field" style={{ gridColumn: "1 / -1" }}>
                    <label>Allowed Domains (comma-separated)</label>
                    <input
                      className="ns-ai-input"
                      placeholder="docs.example.com"
                      value={form.allowedDomainsText}
                      onChange={(e) => setForm((p) => ({ ...p, allowedDomainsText: e.target.value }))}
                    />
                  </div>
                  {form.researchMode === "objective_research" && (
                    <label style={{ gridColumn: "1 / -1", display: "flex", alignItems: "center", gap: 8, fontSize: "0.82rem", color: "var(--ps-text-secondary)", cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={form.discoverSitemap}
                        onChange={(e) => setForm((p) => ({ ...p, discoverSitemap: e.target.checked }))}
                      />
                      <span>Discover additional URLs from site /sitemap.xml (when depth &ge; 1)</span>
                    </label>
                  )}
                </div>
              )}
            </div>
          )}

          {suggestedMatches.length > 0 && (
            <div className="ns-modal-match-row">
              <span style={{ fontSize: "0.82rem", color: "var(--ps-text-light)" }}>
                Existing match: <strong>{suggestedMatches[0].title}</strong>
              </span>
              <button
                type="button"
                className="ns-ai-btn secondary sm"
                onClick={() => {
                  onClose();
                  navigate(`/client/intelligence/projects/${suggestedMatches[0]._id}`);
                }}
              >
                Open Existing
              </button>
            </div>
          )}

          <div className="ns-create-modal-foot">
            <button type="button" className="ps-btn-dark" disabled={creating} onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="ps-btn-white" disabled={creating}>
              <Play size={14} />
              <span>{creating ? "Starting..." : "Start Project"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
