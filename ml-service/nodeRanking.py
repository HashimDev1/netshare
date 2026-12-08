"""
NetShare Machine Learning Service — Node Suitability Ranking Engine
===================================================================
Provides model loading, input validation, and real-time inference for
ranking decentralized candidate nodes based on operational telemetry:
Latency, Bandwidth Availability, Reliability Score, and Success Rate.

When a validated scikit-learn model artifact is available, it provides
ML-based inference. If scikit-learn or the model artifact is absent,
it executes the identical, deterministic analytical regression fallback.
"""

import os
import sys
import math
import json
import logging

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("netshare-ml")

try:
    import joblib
    import numpy as np
    from sklearn.ensemble import RandomForestRegressor
    SKLEARN_AVAILABLE = True
except ImportError:
    SKLEARN_AVAILABLE = False
    logger.warning("scikit-learn or joblib not installed; using analytical regression engine.")

BASE_DIR = os.path.dirname(__file__)
MODELS_DIR = os.path.join(BASE_DIR, "models")
MODEL_FILE_PRIMARY = os.path.join(MODELS_DIR, "node_ranker_v1.joblib")
MODEL_FILE_LEGACY = os.path.join(BASE_DIR, "node_ranker.joblib")
SCHEMA_FILE = os.path.join(MODELS_DIR, "schema_v1.json")
MODEL_CARD_FILE = os.path.join(MODELS_DIR, "model_card.json")

# Documented bounds and neutral defaults for feature validation
FEATURE_CONSTRAINTS = {
    "latency": {"min": 0.0, "max": 2000.0, "default": 250.0},
    "bandwidth": {"min": 0.0, "max": 100000.0, "default": 100.0},
    "reliability": {"min": 0.0, "max": 100.0, "default": 100.0},
    "successRate": {"min": 0.0, "max": 100.0, "default": 100.0},
}


class NodeRankingModel:
    """Production-grade node ranking model wrapper with input validation and analytical fallback."""

    def __init__(self, model_path=None):
        self.model = None
        self.model_path = None
        self.model_version = "analytical-fallback"
        self.model_type = "AnalyticalFallback"
        self.schema_version = "1.0.0"
        self.schema_valid = False
        self.use_sklearn = SKLEARN_AVAILABLE
        self.is_production_ready = False
        self.validate_schema()
        self.load_model(model_path)

    def validate_schema(self):
        """Validates feature schema artifact if present against required input features."""
        expected = ["latency", "bandwidth", "reliability", "successRate"]
        if os.path.isfile(SCHEMA_FILE):
            try:
                with open(SCHEMA_FILE, "r", encoding="utf-8") as fh:
                    schema = json.load(fh)
                names = [f.get("name") for f in schema.get("features", []) if isinstance(f, dict)]
                self.schema_version = str(schema.get("version") or "1.0.0")
                self.schema_valid = (names == expected)
                return self.schema_valid
            except Exception as e:
                logger.error(f"Failed validating schema file at {SCHEMA_FILE}: {e}")
                self.schema_valid = False
                return False
        self.schema_valid = list(FEATURE_CONSTRAINTS.keys()) == expected
        return self.schema_valid

    def load_model(self, custom_path=None):
        """
        Loads the serialized model artifact safely without auto-training on startup.
        If the artifact is missing or corrupted, sets model to None (analytical fallback active).
        """
        candidate_paths = [custom_path] if custom_path else [MODEL_FILE_PRIMARY, MODEL_FILE_LEGACY]

        for path in candidate_paths:
            if path and os.path.isfile(path):
                try:
                    loaded = joblib.load(path)
                    if hasattr(loaded, "predict"):
                        self.model = loaded
                        self.model_path = path
                        self.model_type = loaded.__class__.__name__
                        self.model_version = "1.0.0-synthetic-validated"
                        logger.info(f"Loaded ML model '{self.model_type}' from {path}")
                        return True
                    else:
                        logger.error(f"Loaded artifact at {path} does not implement 'predict'")
                except Exception as e:
                    logger.error(f"Failed to load model artifact at {path}: {e}")

        self.model = None
        self.model_path = None
        self.model_type = "AnalyticalFallback"
        self.model_version = "analytical-fallback"
        logger.info("Using analytical regression fallback (no scikit-learn model artifact loaded)")
        return False

    @staticmethod
    def validate_features(latency, bandwidth, reliability, success_rate):
        """
        Strictly validates and bounds incoming numeric features.
        Rejects non-finite values (NaN, +inf, -inf) and non-numeric inputs.
        """
        raw = {
            "latency": latency,
            "bandwidth": bandwidth,
            "reliability": reliability,
            "successRate": success_rate,
        }

        cleaned = {}
        for name, val in raw.items():
            if val is None:
                val = FEATURE_CONSTRAINTS[name]["default"]

            try:
                numeric_val = float(val)
            except (TypeError, ValueError):
                raise ValueError(f"Feature '{name}' must be a numeric value, received: {type(val).__name__}")

            if not math.isfinite(numeric_val):
                raise ValueError(f"Feature '{name}' must be finite, received: {numeric_val}")

            limits = FEATURE_CONSTRAINTS[name]
            cleaned[name] = max(limits["min"], min(limits["max"], numeric_val))

        return cleaned["latency"], cleaned["bandwidth"], cleaned["reliability"], cleaned["successRate"]

    def predict_score(self, latency=None, bandwidth=None, reliability=None, success_rate=None):
        """
        Predicts continuous suitability score in [0.0, 1.0] for a single candidate node.
        Uses Random Forest regressor when loaded; otherwise executes analytical formula.
        """
        lat, bw, rel, succ = self.validate_features(latency, bandwidth, reliability, success_rate)

        if self.use_sklearn and self.model is not None:
            try:
                features = np.array([[lat, bw, rel, succ]], dtype=np.float64)
                score = float(self.model.predict(features)[0])
                return round(float(max(0.0, min(1.0, score))), 4)
            except Exception as e:
                logger.warning(f"Model prediction error ({e}); using analytical fallback")

        # Deterministic analytical regression fallback:
        # Latency penalty: 1.0 at 0ms down to 0.0 at 500ms
        lat_score = max(0.0, min(1.0, 1.0 - (lat / 500.0)))
        # Bandwidth quota score: full credit at >= 2048 MB
        bw_score = max(0.0, min(1.0, bw / 2048.0))
        # Reliability score (0-1)
        rel_score = max(0.0, min(1.0, rel / 100.0))
        # Success rate score (0-1)
        succ_score = max(0.0, min(1.0, succ / 100.0))

        composite = (0.40 * rel_score) + (0.25 * lat_score) + (0.20 * bw_score) + (0.15 * succ_score)
        return round(float(max(0.0, min(1.0, composite))), 4)

    def rank_nodes(self, nodes_data):
        """
        Ranks a batch of candidate node dictionaries.
        Guarantees deterministic descending sort by nodeScore, tie-breaking by node ID.
        """
        if not isinstance(nodes_data, list):
            raise ValueError("Input 'nodes' must be a list")

        if len(nodes_data) == 0:
            return []

        if len(nodes_data) > 500:
            raise ValueError(f"Batch size exceeds maximum limit of 500 (received {len(nodes_data)})")

        ranked = []
        for index, node in enumerate(nodes_data):
            if not isinstance(node, dict):
                raise ValueError(f"Node at index {index} must be a dictionary")

            node_id = str(node.get("id", node.get("_id", f"node_{index}"))).strip()
            if not node_id:
                raise ValueError(f"Node at index {index} has invalid or empty 'id'")

            # Handle flexible naming conventions while enforcing strict numeric types
            lat = node.get("latency", node.get("latencyMs", None))
            if "bandwidth" in node:
                bw = node.get("bandwidth")
            elif "bandwidthLimitMB" in node:
                bw = max(0.0, float(node.get("bandwidthLimitMB", 0)) - float(node.get("usedBandwidthMB", 0)))
            else:
                bw = None

            rel = node.get("reliability", node.get("reliabilityScore", None))
            succ = node.get("successRate", None)

            score = self.predict_score(lat, bw, rel, succ)
            ranked.append({
                **node,
                "id": node_id,
                "nodeScore": score,
            })

        # Deterministic sort: highest score first, then alphabetical by id
        ranked.sort(key=lambda x: (-x["nodeScore"], str(x["id"])))
        return ranked

    def get_metadata(self):
        """Returns service metadata, feature definitions, and model readiness state."""
        return {
            "service": "NetShare ML Ranking Microservice",
            "status": "online",
            "modelLoaded": self.model is not None,
            "modelType": self.model_type,
            "modelVersion": self.model_version,
            "schemaValid": self.schema_valid,
            "schemaVersion": self.schema_version,
            "modelArtifact": os.path.basename(self.model_path) if self.model_path else None,
            "readyForProduction": self.is_production_ready,
            "dataProvenance": (
                "experimental_synthetic_validation_only (random forest trained on 5,000 synthetic samples; 19 real TaskResults available)"
            ),
            "features": list(FEATURE_CONSTRAINTS.keys()),
            "featureConstraints": FEATURE_CONSTRAINTS,
        }


# Global singleton instance
ranker = NodeRankingModel()


def rank_node(latency=None, bandwidth=None, reliability=None, success_rate=None):
    """Module-level helper to predict score directly."""
    return ranker.predict_score(latency, bandwidth, reliability, success_rate)


if __name__ == "__main__":
    print("[NetShare ML] Node Ranking Model Initialized.")
    meta = ranker.get_metadata()
    print(json.dumps(meta, indent=2))
