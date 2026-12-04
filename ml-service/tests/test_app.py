"""
Integration tests for NetShare Flask ML API (app.py)
"""

import json
import pytest
from app import app


@pytest.fixture
def client():
    app.config["TESTING"] = True
    with app.test_client() as client:
        yield client


def test_health_endpoint(client):
    response = client.get("/health")
    assert response.status_code == 200
    data = response.get_json()
    assert data["service"] == "NetShare ML Ranking Microservice"
    assert data["status"] == "online"
    assert "modelLoaded" in data
    assert "features" in data
    assert data["features"] == ["latency", "bandwidth", "reliability", "successRate"]


def test_ready_endpoint(client):
    response = client.get("/ready")
    assert response.status_code == 200
    data = response.get_json()
    assert data["ready"] is True


def test_predict_score_valid(client):
    payload = {
        "latency": 35.0,
        "bandwidth": 2400.0,
        "reliability": 98.0,
        "successRate": 99.0,
    }
    response = client.post("/predict-score", json=payload)
    assert response.status_code == 200
    data = response.get_json()
    assert data["status"] == "success"
    assert "nodeScore" in data
    assert 0.0 <= data["nodeScore"] <= 1.0
    assert data["inputs"]["latency"] == 35.0


def test_predict_score_rejects_non_finite(client):
    payload = {
        "latency": "NaN",
        "bandwidth": 2400.0,
    }
    response = client.post("/predict-score", json=payload)
    assert response.status_code == 400
    data = response.get_json()
    assert data["status"] == "error"
    assert "finite" in data["message"].lower() or "numeric" in data["message"].lower()


def test_predict_score_rejects_invalid_type(client):
    payload = {
        "latency": "invalid_string",
    }
    response = client.post("/predict-score", json=payload)
    assert response.status_code == 400
    data = response.get_json()
    assert data["status"] == "error"


def test_rank_nodes_valid(client):
    payload = {
        "nodes": [
            {"id": "node_fiber", "latency": 15, "bandwidth": 4000, "reliability": 99, "successRate": 99},
            {"id": "node_satellite", "latency": 450, "bandwidth": 200, "reliability": 60, "successRate": 70},
        ]
    }
    response = client.post("/rank-nodes", json=payload)
    assert response.status_code == 200
    data = response.get_json()
    assert data["status"] == "success"
    assert data["count"] == 2
    assert len(data["rankedNodes"]) == 2
    assert data["rankedNodes"][0]["id"] == "node_fiber"
    assert data["rankedNodes"][1]["id"] == "node_satellite"
    assert data["rankedNodes"][0]["nodeScore"] > data["rankedNodes"][1]["nodeScore"]


def test_rank_nodes_empty_list(client):
    payload = {"nodes": []}
    response = client.post("/rank-nodes", json=payload)
    assert response.status_code == 200
    data = response.get_json()
    assert data["status"] == "success"
    assert data["count"] == 0
    assert data["rankedNodes"] == []


def test_rank_nodes_malformed_payload(client):
    # Missing 'nodes' field
    response = client.post("/rank-nodes", json={"wrong_key": 123})
    assert response.status_code == 400

    # 'nodes' is not an array
    response = client.post("/rank-nodes", json={"nodes": "not_an_array"})
    assert response.status_code == 400
