from __future__ import annotations

import pytest
from httpx import AsyncClient


@pytest.mark.asyncio
async def test_fraud_graph_detects_all_seeded_topologies(test_client: AsyncClient) -> None:
    resp = await test_client.get("/api/fraud/graph")
    assert resp.status_code == 200
    data = resp.json()

    summary = data["summary"]
    assert summary["circular_rings_count"] >= 1
    assert summary["smurfing_alerts_count"] >= 1
    assert summary["mule_clusters_count"] >= 1
    assert summary["total_nodes"] >= 16
    assert summary["total_edges"] >= 10

    pattern_types = {a["pattern_type"] for a in data["alerts"]}
    assert {"CIRCULAR_RING", "SMURFING_STRUCTURING", "MULE_HUB_CLUSTER"}.issubset(pattern_types)

    # All nodes must carry deterministic non-NaN SVG coordinates and risk scores 0-100
    for node in data["nodes"]:
        assert 0.0 <= node["risk_score"] <= 100.0
        assert 0.0 <= node["x"] <= 820.0
        assert 0.0 <= node["y"] <= 460.0


@pytest.mark.asyncio
async def test_simulate_ring_injects_real_balanced_transfers(test_client: AsyncClient) -> None:
    resp = await test_client.post("/api/fraud/simulate-ring")
    assert resp.status_code == 200
    payload = resp.json()
    assert len(payload["injected_transfers"]) == 3
    assert payload["graph"]["summary"]["circular_rings_count"] >= 1

    tb = (await test_client.get("/api/ledger/trial-balance")).json()
    assert tb["balanced"] is True
    assert tb["delta_cents"] == 0
