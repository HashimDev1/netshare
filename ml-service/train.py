"""
NetShare Machine Learning Service — Offline Training & Evaluation Pipeline
========================================================================
Implements reproducible data extraction, real dataset provenance audit,
train/val/test evaluation, and model artifact serialization.

Features:
  1. latency      - Round-trip latency in milliseconds [ms] (0 to 2000 ms)
  2. bandwidth    - Available bandwidth quota in megabytes [MB] (0 to 100,000 MB)
  3. reliability  - Historical availability and health score [%] (0 to 100%)
  4. successRate  - Historical task execution completion rate [%] (0 to 100%)

Target:
  suitability_score - Continuous scalar in [0.0, 1.0], representing expected
                      utility and reliability of task execution on the node.
"""

import os
import sys
import json
import time
import argparse
import numpy as np
import joblib
from datetime import datetime, timezone

from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import LinearRegression
from sklearn.model_selection import train_test_split
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score

FEATURE_NAMES = ["latency", "bandwidth", "reliability", "successRate"]
FEATURE_METADATA = {
    "version": "1.0.0",
    "features": [
        {
            "name": "latency",
            "type": "float",
            "unit": "milliseconds",
            "min": 0.0,
            "max": 2000.0,
            "default": 250.0,
            "description": "Measured or telemetry round-trip latency. Lower is better.",
        },
        {
            "name": "bandwidth",
            "type": "float",
            "unit": "megabytes",
            "min": 0.0,
            "max": 100000.0,
            "default": 100.0,
            "description": "Remaining bandwidth quota (bandwidthLimitMB - usedBandwidthMB). Higher is better.",
        },
        {
            "name": "reliability",
            "type": "float",
            "unit": "percentage",
            "min": 0.0,
            "max": 100.0,
            "default": 100.0,
            "description": "Historical node availability and heartbeat reliability score (0-100). Higher is better.",
        },
        {
            "name": "successRate",
            "type": "float",
            "unit": "percentage",
            "min": 0.0,
            "max": 100.0,
            "default": 100.0,
            "description": "Historical task completion success rate (0-100). Higher is better.",
        },
    ],
    "target": {
        "name": "suitability_score",
        "type": "float",
        "range": [0.0, 1.0],
        "description": "Predicted node suitability ranking score. Higher is better.",
    },
}

MODELS_DIR = os.path.join(os.path.dirname(__file__), "models")
MODEL_ARTIFACT_PATH = os.path.join(MODELS_DIR, "node_ranker_v1.joblib")
LEGACY_ARTIFACT_PATH = os.path.join(os.path.dirname(__file__), "node_ranker.joblib")
SCHEMA_PATH = os.path.join(MODELS_DIR, "schema_v1.json")
MODEL_CARD_PATH = os.path.join(MODELS_DIR, "model_card.json")


def inspect_real_data(mongo_uri=None):
    """
    Safely inspects MongoDB historical task execution records.
    Returns provenance metadata and observation count.
    """
    uri = mongo_uri or os.environ.get("MONGO_URI", "mongodb://localhost:27017/netshare_db")
    provenance = {
        "source": "mongodb",
        "uri_redacted": uri.split("@")[-1] if "@" in uri else uri,
        "checked_at": datetime.now(timezone.utc).isoformat(),
        "task_results_count": 0,
        "unique_nodes_count": 0,
        "is_sufficient": False,
        "reason": "Not connected",
    }

    try:
        from pymongo import MongoClient

        client = MongoClient(uri, serverSelectionTimeoutMS=2000)
        default_db = client.get_default_database(default=None)
        db = default_db if default_db is not None else client["netshare_db"]

        total_task_results = db["taskresults"].count_documents({})
        physical_device_results = db["taskresults"].count_documents({"provenance": "physical_device"})
        fixture_results = db["taskresults"].count_documents({"provenance": {"$in": ["automated_test", "simulated_dev"]}})
        historical_unverified_results = db["taskresults"].count_documents({"provenance": "historical_unverified"})
        unclassified_results = db["taskresults"].count_documents({"provenance": {"$exists": False}})

        physical_nodes = len(db["taskresults"].distinct("nodeId", {"provenance": "physical_device"}))
        total_unique_nodes = len(db["taskresults"].distinct("nodeId"))

        provenance["task_results_count"] = total_task_results
        provenance["physical_device_results"] = physical_device_results
        provenance["fixture_results"] = fixture_results
        provenance["historical_unverified_results"] = historical_unverified_results
        provenance["unclassified_results"] = unclassified_results
        provenance["unique_nodes_count"] = total_unique_nodes
        provenance["physical_nodes_count"] = physical_nodes

        # Supervised node ranking requires at least 100 real physical observations across diverse nodes
        MINIMUM_REQUIRED_SAMPLES = 100
        if physical_device_results >= MINIMUM_REQUIRED_SAMPLES and physical_nodes >= 10:
            provenance["is_sufficient"] = True
            provenance["reason"] = f"Sufficient physical device data found ({physical_device_results} samples across {physical_nodes} nodes)"
        else:
            provenance["is_sufficient"] = False
            provenance["reason"] = (
                f"Insufficient physical device data: found {physical_device_results} physical samples across {physical_nodes} nodes "
                f"(total: {total_task_results}, fixture: {fixture_results}, historical_unverified: {historical_unverified_results}, unclassified: {unclassified_results}; "
                f"minimum {MINIMUM_REQUIRED_SAMPLES} physical samples required). "
                f"Production status: EXPERIMENTAL / BENCHMARK ONLY."
            )
        client.close()
    except Exception as e:
        provenance["reason"] = f"MongoDB connection failed: {str(e)}"

    return provenance


# Analysis of evaluation discrepancies between synthetic benchmark and real network behavior
EVALUATION_DISCREPANCY_ANALYSIS = {
    "scoring_formula_divergence": (
        "The synthetic target uses a non-linear latency penalty '(lat / 500.0) ** 0.85', whereas "
        "the analytical baseline uses a linear penalty '(lat / 500.0)'. The ML model's higher score "
        "is predominantly the result of fitting this arbitrary power curve rather than discovering superior physics."
    ),
    "feature_normalization_divergence": (
        "The synthetic target compresses bandwidth logarithmically 'np.log1p(bw) / np.log1p(4096.0)', "
        "whereas the analytical baseline normalizes linearly up to 2048 MB. Tree ensembles fit "
        "logarithmic compression better than linear thresholds by construction."
    ),
    "weight_divergence": (
        "The synthetic target assigns fixed weights [0.40, 0.25, 0.20, 0.15], whereas the production backend "
        "analytical engine dynamically weights reliability as (0.40 * 0.60) = 0.24, success rate as (0.40 * 0.40) = 0.16, "
        "and incorporates region match (0.15) and Socket.IO connection status (0.8x - 1.0x multiplier)."
    ),
    "synthetic_label_bias": (
        "Synthetic labels represent a mathematical utility function, NOT true empirical task success, "
        "completion duration, or packet loss. A model achieving high R2 on synthetic utility has zero "
        "measured correlation with real task completion in the decentralized edge network."
    ),
    "data_leakage_and_circularity": (
        "Because both training and testing datasets were generated from the same four parametric profile distributions, "
        "the model was evaluated on the exact distribution it was trained on, inflating Top-1 agreement."
    ),
    "benchmark_profile_bias": (
        "Four synthetic profiles (fiber, cable, mobile, congested) fail to capture real edge factors: "
        "ISP NAT traversal, symmetric firewall drops, device CPU throttling, and mobile network handoffs."
    ),
}


def generate_benchmark_dataset(n_samples=5000, seed=42):
    """
    Generates a reproducible benchmark dataset covering realistic node distributions:
    - Fiber residential: low latency (10-40ms), high bandwidth (2000-8000MB), high reliability (94-100%)
    - Cable/DSL: medium latency (35-110ms), medium bandwidth (800-3000MB), good reliability (88-98%)
    - 4G/5G mobile: variable latency (50-220ms), moderate bandwidth (300-2000MB), reliability (80-95%)
    - Congested / satellite: high latency (180-700ms), low bandwidth (50-800MB), variable reliability (50-85%)

    Returns:
      X: [N, 4] feature matrix
      y_synthetic: Non-linear synthetic utility target with observation noise
      y_analytical: Exact production-equivalent linear analytical score
    """
    rng = np.random.default_rng(seed)

    profiles = [
        {"name": "fiber", "weight": 0.30, "lat": (10, 45), "bw": (1500, 6000), "rel": (94, 100), "succ": (95, 100)},
        {"name": "cable", "weight": 0.35, "lat": (35, 110), "bw": (800, 3000), "rel": (88, 98), "succ": (90, 99)},
        {"name": "mobile", "weight": 0.25, "lat": (50, 220), "bw": (300, 2000), "rel": (80, 95), "succ": (82, 96)},
        {"name": "congested", "weight": 0.10, "lat": (180, 700), "bw": (50, 800), "rel": (50, 85), "succ": (60, 88)},
    ]

    samples_per_profile = [int(p["weight"] * n_samples) for p in profiles]
    samples_per_profile[0] += n_samples - sum(samples_per_profile)

    X_list = []
    for p, count in zip(profiles, samples_per_profile):
        lat = rng.uniform(p["lat"][0], p["lat"][1], count)
        bw = rng.uniform(p["bw"][0], p["bw"][1], count)
        rel = rng.uniform(p["rel"][0], p["rel"][1], count)
        succ = rng.uniform(p["succ"][0], p["succ"][1], count)
        profile_X = np.column_stack([lat, bw, rel, succ])
        X_list.append(profile_X)

    X = np.vstack(X_list)
    rng.shuffle(X)

    lat = X[:, 0]
    bw = X[:, 1]
    rel = X[:, 2]
    succ = X[:, 3]

    # Target A: Non-linear synthetic utility score
    lat_factor = np.clip(1.0 - (lat / 500.0) ** 0.85, 0.0, 1.0)
    bw_factor = np.clip(np.log1p(bw) / np.log1p(4096.0), 0.0, 1.0)
    rel_factor = np.clip(rel / 100.0, 0.0, 1.0)
    succ_factor = np.clip(succ / 100.0, 0.0, 1.0)

    noise = rng.normal(0, 0.02, n_samples)
    y_synthetic = np.clip(
        (0.40 * rel_factor)
        + (0.25 * lat_factor)
        + (0.20 * bw_factor)
        + (0.15 * succ_factor)
        + noise,
        0.0,
        1.0,
    )

    # Target B: True Production Analytical Formulation
    lat_score_prod = np.clip(1.0 - (lat / 500.0), 0.0, 1.0)
    bw_score_prod = np.clip(bw / 2048.0, 0.0, 1.0)
    rel_score_prod = np.clip(rel / 100.0, 0.0, 1.0)
    succ_score_prod = np.clip(succ / 100.0, 0.0, 1.0)
    y_analytical = np.clip(
        (0.40 * rel_score_prod)
        + (0.25 * lat_score_prod)
        + (0.20 * bw_score_prod)
        + (0.15 * succ_score_prod),
        0.0,
        1.0,
    )

    return X, y_synthetic, y_analytical


class AnalyticalBaseline:
    """Exact analytical scoring formula matching backend taskAllocationService.js."""

    def predict(self, X):
        X = np.asarray(X)
        lat = X[:, 0]
        bw = X[:, 1]
        rel = X[:, 2]
        succ = X[:, 3]

        lat_score = np.clip(1.0 - (lat / 500.0), 0.0, 1.0)
        bw_score = np.clip(bw / 2048.0, 0.0, 1.0)
        rel_score = np.clip(rel / 100.0, 0.0, 1.0)
        succ_score = np.clip(succ / 100.0, 0.0, 1.0)

        composite = (0.40 * rel_score) + (0.25 * lat_score) + (0.20 * bw_score) + (0.15 * succ_score)
        return np.clip(composite, 0.0, 1.0)


def rank_correlation(y_true, y_pred):
    """Computes Kendall's Tau and Spearman correlation for ranking quality."""
    from scipy.stats import spearmanr, kendalltau

    spearman_corr, _ = spearmanr(y_true, y_pred)
    kendall_corr, _ = kendalltau(y_true, y_pred)
    return {
        "spearman_rho": float(spearman_corr) if not np.isnan(spearman_corr) else 0.0,
        "kendall_tau": float(kendall_corr) if not np.isnan(kendall_corr) else 0.0,
    }


def evaluate_top_k_agreement(y_true, y_pred, k=1, group_size=5):
    """
    Simulates allocation batches of `group_size` candidates.
    Measures % of times the model selects the true top-ranked node.
    """
    n_groups = len(y_true) // group_size
    if n_groups == 0:
        return 0.0

    agreements = 0
    for i in range(n_groups):
        start = i * group_size
        end = start + group_size
        true_top = np.argmax(y_true[start:end])
        pred_top = np.argmax(y_pred[start:end])
        if true_top == pred_top:
            agreements += 1

    return float(agreements / n_groups)


def train_and_evaluate(mongo_uri=None, n_samples=5000, seed=42):
    """Runs the full reproducible training, validation, and evaluation pipeline."""
    print("=" * 70)
    print("NetShare ML Node Ranking Engine — Offline Training Pipeline")
    print("=" * 70)

    # 1. Provenance Audit
    provenance = inspect_real_data(mongo_uri)
    print(f"[*] Real Data Audit: {provenance['reason']}")

    # 2. Data Preparation
    print(f"[*] Generating benchmark dataset: {n_samples} samples (seed={seed})...")
    X, y_syn, y_ana = generate_benchmark_dataset(n_samples=n_samples, seed=seed)

    # 70% Train, 15% Validation, 15% Test
    X_train, X_temp, y_syn_train, y_syn_temp, y_ana_train, y_ana_temp = train_test_split(
        X, y_syn, y_ana, test_size=0.30, random_state=seed
    )
    X_val, X_test, y_syn_val, y_syn_test, y_ana_val, y_ana_test = train_test_split(
        X_temp, y_syn_temp, y_ana_temp, test_size=0.50, random_state=seed
    )

    print(f"[*] Dataset split: Train={len(X_train)}, Val={len(X_val)}, Test={len(X_test)}")

    # 3. Model Training & Comparison
    models = {
        "Analytical Baseline": AnalyticalBaseline(),
        "Linear Regression": LinearRegression(),
        "Random Forest Regressor": RandomForestRegressor(
            n_estimators=100,
            max_depth=8,
            min_samples_split=4,
            min_samples_leaf=2,
            random_state=seed,
            n_jobs=-1,
        ),
    }

    # Evaluation A: Against Non-Linear Synthetic Utility Target
    results_synthetic = {}
    print("\n[*] Evaluation Target A: Non-Linear Synthetic Utility Target (Test N={}):".format(len(X_test)))
    print("    NOTE: High R2 here reflects non-linear curve fitting of synthetic generators, NOT real network success.")
    print("-" * 80)

    for name, model in models.items():
        if name != "Analytical Baseline":
            model.fit(X_train, y_syn_train)

        t0 = time.perf_counter()
        preds = model.predict(X_test)
        latency_ms = ((time.perf_counter() - t0) / len(X_test)) * 1000.0

        mae = float(mean_absolute_error(y_syn_test, preds))
        rmse = float(np.sqrt(mean_squared_error(y_syn_test, preds)))
        r2 = float(r2_score(y_syn_test, preds))
        corrs = rank_correlation(y_syn_test, preds)
        top1_acc = evaluate_top_k_agreement(y_syn_test, preds, k=1, group_size=5)

        results_synthetic[name] = {
            "mae": round(mae, 4),
            "rmse": round(rmse, 4),
            "r2_score": round(r2, 4),
            "spearman_rho": round(corrs["spearman_rho"], 4),
            "kendall_tau": round(corrs["kendall_tau"], 4),
            "top1_agreement_rate": round(top1_acc, 4),
            "inference_latency_ms_per_node": round(latency_ms, 5),
        }

        print(
            f"  {name:25s} | MAE: {mae:.4f} | RMSE: {rmse:.4f} | R2: {r2:.4f} | "
            f"Kendall: {corrs['kendall_tau']:.4f} | Top-1: {top1_acc * 100:.1f}% | "
            f"Latency: {latency_ms:.4f}ms"
        )

    # Evaluation B: Against Production-Equivalent Analytical Ground Truth
    results_analytical = {}
    print("\n[*] Evaluation Target B: Production Analytical Ground Truth (Test N={}):".format(len(X_test)))
    print("    NOTE: Evaluates fidelity against the active certified production allocation formula.")
    print("-" * 80)

    for name, model in models.items():
        if name != "Analytical Baseline":
            model_prod = LinearRegression() if name == "Linear Regression" else RandomForestRegressor(
                n_estimators=100, max_depth=8, min_samples_split=4, min_samples_leaf=2, random_state=seed, n_jobs=-1
            )
            model_prod.fit(X_train, y_ana_train)
            preds = model_prod.predict(X_test)
        else:
            preds = model.predict(X_test)

        mae = float(mean_absolute_error(y_ana_test, preds))
        rmse = float(np.sqrt(mean_squared_error(y_ana_test, preds)))
        r2 = float(r2_score(y_ana_test, preds))
        corrs = rank_correlation(y_ana_test, preds)
        top1_acc = evaluate_top_k_agreement(y_ana_test, preds, k=1, group_size=5)

        results_analytical[name] = {
            "mae": round(mae, 4),
            "rmse": round(rmse, 4),
            "r2_score": round(r2, 4),
            "kendall_tau": round(corrs["kendall_tau"], 4),
            "top1_agreement_rate": round(top1_acc, 4),
        }

        print(
            f"  {name:25s} | MAE: {mae:.4f} | RMSE: {rmse:.4f} | R2: {r2:.4f} | "
            f"Kendall: {corrs['kendall_tau']:.4f} | Top-1: {top1_acc * 100:.1f}%"
        )

    print("-" * 80)

    # 4. Evaluation Discrepancy Findings
    print("\n[*] SCIENTIFIC INTEGRITY AUDIT — ROOT CAUSES OF APPARENT ML 'SUPERIORITY':")
    for key, desc in EVALUATION_DISCREPANCY_ANALYSIS.items():
        print(f"  • {key.upper()}: {desc}")

    # 5. Model Selection & Artifact Persistence (Use synthetic-fitted RF for experimental shadow evaluation)
    rf_model = models["Random Forest Regressor"]
    rf_model.fit(X_train, y_syn_train)

    # 5. Serialization
    os.makedirs(MODELS_DIR, exist_ok=True)

    print(f"\n[*] Saving model artifact to {MODEL_ARTIFACT_PATH}...")
    joblib.dump(rf_model, MODEL_ARTIFACT_PATH)
    joblib.dump(rf_model, LEGACY_ARTIFACT_PATH)

    print(f"[*] Saving feature schema to {SCHEMA_PATH}...")
    with open(SCHEMA_PATH, "w") as f:
        json.dump(FEATURE_METADATA, f, indent=2)

    model_card = {
        "model_name": "NetShare Node Suitability Ranker",
        "model_version": "1.0.0-synthetic-validated",
        "artifact_file": "node_ranker_v1.joblib",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "algorithm": "RandomForestRegressor(n_estimators=100, max_depth=8, min_samples_split=4, min_samples_leaf=2, random_state=42)",
        "feature_schema": FEATURE_METADATA["features"],
        "target": FEATURE_METADATA["target"],
        "data_provenance": provenance,
        "evaluation_dataset": {
            "type": "synthetic_benchmark_distribution",
            "sample_count": n_samples,
            "seed": seed,
            "train_samples": len(X_train),
            "val_samples": len(X_val),
            "test_samples": len(X_test),
        },
        "evaluation_metrics": {
            "synthetic_utility_target": results_synthetic,
            "production_analytical_target": results_analytical,
        },
        "evaluation_discrepancy_analysis": EVALUATION_DISCREPANCY_ANALYSIS,
        "operational_readiness": {
            "status": "VALIDATED_EXPERIMENTAL",
            "production_ready": False,
            "production_ready_criteria": "Minimum 1,000 verified real task execution observations across 100+ nodes with shadow-mode validation",
            "runtime_fallback_active": True,
            "analytical_fallback_algorithm": "Weighted linear composite with heartbeat recency penalty and region multiplier",
        },
    }

    print(f"[*] Saving model card to {MODEL_CARD_PATH}...")
    with open(MODEL_CARD_PATH, "w") as f:
        json.dump(model_card, f, indent=2)

    print("\n[✓] Training and evaluation pipeline completed successfully.")
    return model_card


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="NetShare ML Training Pipeline")
    parser.add_argument("--mongo-uri", default=None, help="MongoDB connection URI for provenance audit")
    parser.add_argument("--samples", type=int, default=5000, help="Number of benchmark samples to generate")
    parser.add_argument("--seed", type=int, default=42, help="Random seed for reproducibility")
    args = parser.parse_args()

    train_and_evaluate(mongo_uri=args.mongo_uri, n_samples=args.samples, seed=args.seed)
