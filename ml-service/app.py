"""
NetShare Machine Learning Service — Node Suitability Ranking API
================================================================
Flask REST microservice exposing health, prediction, and candidate
ranking endpoints. Replaces runtime training with validated artifact
loading and enforces strict input bounds and deterministic fallbacks.
"""

import os
from flask import Flask, request, jsonify
from nodeRanking import ranker

app = Flask(__name__)


@app.route("/health", methods=["GET"])
def health():
    """Health and model metadata inspection endpoint."""
    meta = ranker.get_metadata()
    return jsonify(meta), 200


@app.route("/ready", methods=["GET"])
def ready():
    """Readiness probe for backend orchestrator verifying model & schema load."""
    model_loaded = ranker.model is not None
    schema_valid = getattr(ranker, "schema_valid", True)
    is_ready = bool(model_loaded and schema_valid)
    payload = {
        "ready": is_ready,
        "service": "NetShare ML Ranking Microservice",
        "modelType": ranker.model_type,
        "modelVersion": ranker.model_version,
        "modelLoaded": model_loaded,
        "schemaValid": schema_valid,
        "schemaVersion": getattr(ranker, "schema_version", "1.0.0"),
        "readyForProduction": ranker.is_production_ready,
    }
    return jsonify(payload), (200 if is_ready else 503)


@app.route("/predict-score", methods=["POST"])
def predict_score():
    """
    Predict node suitability score for a single candidate node.
    Payload:
    {
      "latency": 45.0,
      "bandwidth": 1500.0,
      "reliability": 98.0,
      "successRate": 99.0
    }
    """
    if not request.is_json and not request.data:
        return jsonify({"status": "error", "message": "Expected JSON payload"}), 400

    try:
        data = request.get_json(force=True, silent=False)
        if not isinstance(data, dict):
            return jsonify({"status": "error", "message": "Payload must be a JSON object"}), 400

        lat = data.get("latency")
        bw = data.get("bandwidth")
        rel = data.get("reliability")
        succ = data.get("successRate")

        # Validation occurs inside predict_score
        score = ranker.predict_score(lat, bw, rel, succ)
        validated_lat, validated_bw, validated_rel, validated_succ = ranker.validate_features(lat, bw, rel, succ)

        return jsonify({
            "status": "success",
            "nodeScore": score,
            "modelVersion": ranker.model_version,
            "modelType": ranker.model_type,
            "inputs": {
                "latency": validated_lat,
                "bandwidth": validated_bw,
                "reliability": validated_rel,
                "successRate": validated_succ,
            },
        }), 200

    except ValueError as ve:
        return jsonify({"status": "error", "message": str(ve)}), 400
    except Exception as e:
        return jsonify({"status": "error", "message": "Internal error processing prediction"}), 500


@app.route("/rank-nodes", methods=["POST"])
def rank_nodes():
    """
    Ranks an array of candidate nodes by predicted suitability score.
    Payload:
    {
      "nodes": [
        { "id": "node_1", "latency": 25, "bandwidth": 3000, "reliability": 98, "successRate": 99 },
        { "id": "node_2", "latency": 150, "bandwidth": 800, "reliability": 85, "successRate": 90 }
      ]
    }
    """
    if not request.is_json and not request.data:
        return jsonify({"status": "error", "message": "Expected JSON payload"}), 400

    try:
        data = request.get_json(force=True, silent=False)
        if not isinstance(data, dict):
            return jsonify({"status": "error", "message": "Payload must be a JSON object"}), 400

        if "nodes" not in data:
            return jsonify({"status": "error", "message": "Missing required field 'nodes'"}), 400

        nodes = data.get("nodes")
        if not isinstance(nodes, list):
            return jsonify({"status": "error", "message": "Field 'nodes' must be an array"}), 400

        ranked = ranker.rank_nodes(nodes)

        return jsonify({
            "status": "success",
            "count": len(ranked),
            "rankedNodes": ranked,
            "modelVersion": ranker.model_version,
            "source": "ML" if ranker.model is not None else "analytical_fallback",
        }), 200

    except ValueError as ve:
        return jsonify({"status": "error", "message": str(ve)}), 400
    except Exception as e:
        return jsonify({"status": "error", "message": "Internal error ranking nodes"}), 500


@app.errorhandler(404)
def not_found(_error):
    return jsonify({"status": "error", "message": "Endpoint not found"}), 404


@app.errorhandler(405)
def method_not_allowed(_error):
    return jsonify({"status": "error", "message": "Method not allowed"}), 405


@app.errorhandler(500)
def server_error(_error):
    return jsonify({"status": "error", "message": "Internal server error"}), 500


if __name__ == "__main__":
    try:
        ranker.predict_score(25.0, 2000.0, 99.0, 99.0)
    except Exception:
        pass
    port = int(os.environ.get("PORT", 5001))
    print(f"[NetShare ML] Starting service on port {port} (Model: {ranker.model_type})...")
    app.run(host="0.0.0.0", port=port, debug=False, threaded=True)
