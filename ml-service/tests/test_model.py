"""
Unit tests for NetShare Node Suitability Ranking Engine (nodeRanking.py)
"""

import math
import pytest
from nodeRanking import NodeRankingModel, FEATURE_CONSTRAINTS


def test_feature_validation_valid_inputs():
    lat, bw, rel, succ = NodeRankingModel.validate_features(50.0, 1500.0, 95.0, 98.0)
    assert lat == 50.0
    assert bw == 1500.0
    assert rel == 95.0
    assert succ == 98.0


def test_feature_validation_clamping():
    # Latency above max (2000) should clamp to 2000
    # Reliability below 0 should clamp to 0
    # Success rate above 100 should clamp to 100
    lat, bw, rel, succ = NodeRankingModel.validate_features(3500.0, 200000.0, -20.0, 150.0)
    assert lat == 2000.0
    assert bw == 100000.0
    assert rel == 0.0
    assert succ == 100.0


def test_feature_validation_missing_defaults():
    lat, bw, rel, succ = NodeRankingModel.validate_features(None, None, None, None)
    assert lat == FEATURE_CONSTRAINTS["latency"]["default"]
    assert bw == FEATURE_CONSTRAINTS["bandwidth"]["default"]
    assert rel == FEATURE_CONSTRAINTS["reliability"]["default"]
    assert succ == FEATURE_CONSTRAINTS["successRate"]["default"]


def test_feature_validation_rejects_non_finite():
    with pytest.raises(ValueError, match="must be finite"):
        NodeRankingModel.validate_features(float("nan"), 1000, 95, 95)

    with pytest.raises(ValueError, match="must be finite"):
        NodeRankingModel.validate_features(50, float("inf"), 95, 95)

    with pytest.raises(ValueError, match="must be finite"):
        NodeRankingModel.validate_features(50, 1000, float("-inf"), 95)


def test_feature_validation_rejects_invalid_types():
    with pytest.raises(ValueError, match="must be a numeric value"):
        NodeRankingModel.validate_features("not_a_number", 1000, 95, 95)


def test_predict_score_range_and_determinism():
    model = NodeRankingModel()
    score1 = model.predict_score(latency=30, bandwidth=2500, reliability=99, success_rate=98)
    score2 = model.predict_score(latency=30, bandwidth=2500, reliability=99, success_rate=98)

    assert 0.0 <= score1 <= 1.0
    assert score1 == score2  # Deterministic for identical inputs


def test_analytical_fallback_calculation():
    # Force analytical fallback by passing a dummy nonexistent model path
    model = NodeRankingModel(model_path="nonexistent_model.joblib")
    assert model.model is None
    assert model.model_type == "AnalyticalFallback"

    # Perfect node: 0ms lat, 2048MB bw, 100% rel, 100% succ -> 1.0
    score_perfect = model.predict_score(0, 2048, 100, 100)
    assert score_perfect == 1.0

    # Dead node: 500ms lat, 0MB bw, 0% rel, 0% succ -> 0.0
    score_dead = model.predict_score(500, 0, 0, 0)
    assert score_dead == 0.0


def test_rank_nodes_order_and_tie_breaking():
    model = NodeRankingModel()
    nodes = [
        {"id": "node_slow", "latency": 400, "bandwidth": 200, "reliability": 70, "successRate": 75},
        {"id": "node_fast_b", "latency": 20, "bandwidth": 3000, "reliability": 98, "successRate": 99},
        {"id": "node_fast_a", "latency": 20, "bandwidth": 3000, "reliability": 98, "successRate": 99},
    ]

    ranked = model.rank_nodes(nodes)
    assert len(ranked) == 3
    # Top two should be the fast nodes
    assert ranked[0]["id"] in ["node_fast_a", "node_fast_b"]
    assert ranked[1]["id"] in ["node_fast_a", "node_fast_b"]
    assert ranked[2]["id"] == "node_slow"

    # Tie-breaking by id ascending: 'node_fast_a' should precede 'node_fast_b'
    assert ranked[0]["id"] == "node_fast_a"
    assert ranked[1]["id"] == "node_fast_b"
    assert ranked[0]["nodeScore"] >= ranked[2]["nodeScore"]


def test_rank_nodes_validation_guards():
    model = NodeRankingModel()

    # Empty list
    assert model.rank_nodes([]) == []

    # Non-list input
    with pytest.raises(ValueError, match="must be a list"):
        model.rank_nodes("invalid")

    # Item not a dict
    with pytest.raises(ValueError, match="must be a dictionary"):
        model.rank_nodes(["not_a_dict"])

    # Batch too large
    huge_batch = [{"id": f"node_{i}", "latency": 50} for i in range(501)]
    with pytest.raises(ValueError, match="exceeds maximum limit"):
        model.rank_nodes(huge_batch)
