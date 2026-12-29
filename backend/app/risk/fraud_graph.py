from __future__ import annotations

import json
import math
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any

import networkx as nx
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Account, FraudAlert, FraudRuleConfig, JournalEntry

SYSTEM_EXCLUDE = {"ACC-TREASURY", "ACC-FEE-REV", "ACC-SETTLEMENT"}


def _deterministic_layout(G: nx.DiGraph, cycle_nodes: set[str], hub_nodes: set[str], smurf_nodes: set[str]) -> dict[str, dict[str, float]]:
    """Compute a clean, non-overlapping semantic layout inside an 820x460 SVG viewport."""
    nodes = sorted(G.nodes())
    coords: dict[str, dict[str, float]] = {}

    ring_group = sorted([n for n in nodes if n in cycle_nodes])
    smurf_group = sorted([n for n in nodes if n in smurf_nodes and n not in cycle_nodes])
    hub_group = sorted([n for n in nodes if n in hub_nodes and n not in cycle_nodes and n not in smurf_nodes])
    normal_group = sorted([n for n in nodes if n not in cycle_nodes and n not in hub_nodes and n not in smurf_nodes])

    # Place circular laundering ring(s) prominently on the left-center
    if ring_group:
        cx, cy = 235.0, 215.0
        r = 108.0 if len(ring_group) <= 5 else 128.0
        for i, node_id in enumerate(ring_group):
            angle = -math.pi / 2 + (2 * math.pi * i / len(ring_group))
            coords[node_id] = {
                "x": round(cx + r * math.cos(angle), 1),
                "y": round(cy + r * math.sin(angle), 1),
            }

    # Place mule hub cluster top-right
    if hub_group:
        hub_anchors = [
            (610.0, 145.0),
            (515.0, 82.0),
            (705.0, 82.0),
            (722.0, 185.0),
            (518.0, 200.0),
            (610.0, 232.0),
        ]
        # Prefer hub account (higher in-degree) at center anchor
        hub_sorted = sorted(hub_group, key=lambda n: G.in_degree(n), reverse=True)
        for i, node_id in enumerate(hub_sorted):
            if i < len(hub_anchors):
                ax, ay = hub_anchors[i]
            else:
                angle = 2 * math.pi * i / max(1, len(hub_sorted))
                ax, ay = 610.0 + 115.0 * math.cos(angle), 145.0 + 75.0 * math.sin(angle)
            coords[node_id] = {"x": round(ax, 1), "y": round(ay, 1)}

    # Place smurfing nodes bottom-right
    if smurf_group:
        base_x, base_y = 580.0, 345.0
        for i, node_id in enumerate(smurf_group):
            offset_x = (i - (len(smurf_group) - 1) / 2.0) * 105.0
            coords[node_id] = {
                "x": round(max(360.0, min(755.0, base_x + offset_x)), 1),
                "y": round(base_y + (22.0 if i % 2 else -18.0), 1),
            }

    # Arrange normal clean wallets/merchants cleanly along outer bottom/top arc without collisions
    if normal_group:
        slots = [
            (105.0, 385.0),
            (235.0, 405.0),
            (375.0, 385.0),
            (415.0, 265.0),
            (415.0, 125.0),
            (355.0, 62.0),
            (105.0, 72.0),
            (85.0, 255.0),
            (725.0, 385.0),
            (515.0, 405.0),
        ]
        for i, node_id in enumerate(normal_group):
            if i < len(slots):
                ax, ay = slots[i]
            else:
                angle = math.pi * (i / max(1, len(normal_group)))
                ax = 410.0 + 340.0 * math.cos(angle)
                ay = 230.0 + 185.0 * math.sin(angle)
            coords[node_id] = {"x": round(ax, 1), "y": round(ay, 1)}

    return coords


async def analyze_fraud_graph(session: AsyncSession, persist_alerts: bool = True) -> dict[str, Any]:
    rules = await session.get(FraudRuleConfig, "default")
    smurf_min = int(rules.smurf_min_cents) if rules else 80_000
    smurf_max = int(rules.smurf_max_cents) if rules else 99_999
    smurf_cnt = int(rules.smurf_min_count) if rules else 4
    cyc_min = int(rules.cycle_min_len) if rules else 3
    cyc_max = int(rules.cycle_max_len) if rules else 5
    mule_min = int(rules.mule_min_shared) if rules else 3

    existing_alerts = {
        a.id: a for a in (await session.execute(select(FraudAlert))).scalars().all()
    }

    accounts = (await session.execute(select(Account))).scalars().all()
    account_map = {a.id: a for a in accounts if a.id not in SYSTEM_EXCLUDE}

    entries = (
        await session.execute(
            select(JournalEntry)
            .where(JournalEntry.entry_type.in_(["TRANSFER", "SETTLEMENT", "FRAUD_SIM"]))
            .order_by(JournalEntry.created_at.asc())
        )
    ).scalars().all()

    G = nx.DiGraph()
    for acc_id, acc in account_map.items():
        G.add_node(acc_id, name=acc.name, country=acc.country, category=acc.category)

    edge_agg: dict[tuple[str, str], dict[str, Any]] = {}
    outgoing_by_acc: dict[str, list[JournalEntry]] = defaultdict(list)

    for entry in entries:
        src = entry.source_account_id
        dst = entry.destination_account_id
        if not src or not dst or src not in account_map or dst not in account_map:
            continue
        outgoing_by_acc[src].append(entry)
        pair = (src, dst)
        if pair not in edge_agg:
            edge_agg[pair] = {
                "source": src,
                "target": dst,
                "amount_cents": 0,
                "tx_count": 0,
                "last_tx_at": entry.created_at.isoformat() if entry.created_at else "",
            }
        edge_agg[pair]["amount_cents"] += int(entry.total_amount_cents)
        edge_agg[pair]["tx_count"] += 1
        edge_agg[pair]["last_tx_at"] = entry.created_at.isoformat() if entry.created_at else ""

    for (src, dst), info in edge_agg.items():
        G.add_edge(src, dst, weight=info["amount_cents"] / 100.0, tx_count=info["tx_count"])

    # Centrality metrics
    if len(G.nodes()) > 0 and len(G.edges()) > 0:
        pagerank = nx.pagerank(G, alpha=0.85, weight="weight")
        betweenness = nx.betweenness_centrality(G, normalized=True)
    else:
        pagerank = {n: 0.0 for n in G.nodes()}
        betweenness = {n: 0.0 for n in G.nodes()}

    # 1. Circular laundering rings (configurable length bounds)
    raw_cycles = [c for c in nx.simple_cycles(G, length_bound=cyc_max) if len(c) >= cyc_min]
    # Deduplicate rotated cycles canonically
    seen_cycles: set[tuple[str, ...]] = set()
    detected_cycles: list[list[str]] = []
    for cyc in raw_cycles:
        min_idx = cyc.index(min(cyc))
        canon = tuple(cyc[min_idx:] + cyc[:min_idx])
        if canon not in seen_cycles:
            seen_cycles.add(canon)
            detected_cycles.append(list(canon))

    cycle_nodes: set[str] = set()
    cycle_edges: set[tuple[str, str]] = set()
    alerts_payload: list[dict[str, Any]] = []

    for idx, cyc in enumerate(detected_cycles):
        cycle_nodes.update(cyc)
        cyc_volume = 0
        for i in range(len(cyc)):
            u, v = cyc[i], cyc[(i + 1) % len(cyc)]
            cycle_edges.add((u, v))
            cyc_volume += edge_agg.get((u, v), {}).get("amount_cents", 0)
        path_str = " → ".join(cyc + [cyc[0]])
        alerts_payload.append(
            {
                "id": f"ALT-RING-{idx + 1:02d}",
                "pattern_type": "CIRCULAR_RING",
                "severity": "CRITICAL",
                "risk_score": min(98.5, 84.0 + len(cyc) * 2.5),
                "involved_accounts": cyc,
                "evidence_summary": f"{len(cyc)}-hop closed-loop transfer cycle detected: {path_str}.",
                "total_exposure_cents": int(cyc_volume),
                "status": "OPEN",
            }
        )

    # 2. Smurfing / Structuring bursts (configurable reporting-evasion band)
    smurf_nodes: set[str] = set()
    smurf_edges: set[tuple[str, str]] = set()
    for acc_id, tx_list in outgoing_by_acc.items():
        structured = [t for t in tx_list if smurf_min <= int(t.total_amount_cents) <= smurf_max]
        if len(structured) >= smurf_cnt:
            smurf_nodes.add(acc_id)
            targets = sorted({t.destination_account_id for t in structured if t.destination_account_id})
            for dst in targets:
                smurf_edges.add((acc_id, dst))
            exposure = sum(int(t.total_amount_cents) for t in structured)
            alerts_payload.append(
                {
                    "id": f"ALT-SMURF-{acc_id}",
                    "pattern_type": "SMURFING_STRUCTURING",
                    "severity": "HIGH",
                    "risk_score": min(92.0, 74.0 + len(structured) * 3.0),
                    "involved_accounts": [acc_id] + targets,
                    "evidence_summary": (
                        f"{len(structured)} structured transfers between ${smurf_min/100:,.0f}–${smurf_max/100:,.0f} "
                        f"sent to {', '.join(targets)}."
                    ),
                    "total_exposure_cents": int(exposure),
                    "status": "OPEN",
                }
            )

    # 3. Shared-device mule hub clusters (configurable minimum shared accounts)
    device_clusters: dict[str, list[str]] = defaultdict(list)
    for acc_id, acc in account_map.items():
        if acc.device_fingerprint and not acc.device_fingerprint.startswith("DEV-CLEAN"):
            device_clusters[acc.device_fingerprint].append(acc_id)

    hub_nodes: set[str] = set()
    hub_edges: set[tuple[str, str]] = set()
    for dev_fp, members in device_clusters.items():
        if len(members) >= mule_min:
            hub_nodes.update(members)
            # Include immediate fan-in target hubs
            targets: set[str] = set()
            exposure = 0
            for m in members:
                for dst in G.successors(m):
                    targets.add(dst)
                    hub_nodes.add(dst)
                    hub_edges.add((m, dst))
                    exposure += edge_agg.get((m, dst), {}).get("amount_cents", 0)
            involved = sorted(set(members) | targets)
            alerts_payload.append(
                {
                    "id": f"ALT-MULE-{dev_fp}",
                    "pattern_type": "MULE_HUB_CLUSTER",
                    "severity": "HIGH",
                    "risk_score": min(90.0, 70.0 + len(members) * 4.5),
                    "involved_accounts": involved,
                    "evidence_summary": (
                        f"{len(members)} wallets share device fingerprint {dev_fp} and funnel "
                        f"funds into {', '.join(sorted(targets)) or 'cluster nodes'}."
                    ),
                    "total_exposure_cents": int(exposure),
                    "status": "OPEN",
                }
            )

    # Score every node 0-100
    max_pr = max(pagerank.values()) if pagerank else 1.0
    if max_pr <= 0:
        max_pr = 1.0

    coords = _deterministic_layout(G, cycle_nodes, hub_nodes, smurf_nodes)

    node_rows: list[dict[str, Any]] = []
    for acc_id in sorted(G.nodes()):
        acc = account_map[acc_id]
        pr = pagerank.get(acc_id, 0.0)
        bw = betweenness.get(acc_id, 0.0)
        flags: list[str] = []
        base_score = 10.0 + 22.0 * (pr / max_pr) + 18.0 * bw
        if acc_id in cycle_nodes:
            flags.append("CIRCULAR_RING")
            base_score += 52.0
        if acc_id in smurf_nodes:
            flags.append("SMURFING")
            base_score += 44.0
        if acc_id in hub_nodes:
            flags.append("MULE_CLUSTER")
            base_score += 36.0
        risk_score = round(min(99.0, max(4.0, base_score)), 1)
        pos = coords.get(acc_id, {"x": 410.0, "y": 230.0})
        node_rows.append(
            {
                "id": acc_id,
                "name": acc.name,
                "category": acc.category,
                "country": acc.country,
                "balance_cents": int(acc.balance_cents),
                "device_fingerprint": acc.device_fingerprint,
                "ip_subnet": acc.ip_subnet,
                "in_degree": int(G.in_degree(acc_id)),
                "out_degree": int(G.out_degree(acc_id)),
                "pagerank": round(float(pr), 4),
                "betweenness": round(float(bw), 4),
                "risk_score": risk_score,
                "risk_tier": "CRITICAL" if risk_score >= 80 else ("HIGH" if risk_score >= 55 else ("MEDIUM" if risk_score >= 30 else "LOW")),
                "is_frozen": bool(getattr(acc, "is_frozen", False)),
                "flags": flags,
                "x": pos["x"],
                "y": pos["y"],
            }
        )

    edge_rows: list[dict[str, Any]] = []
    for (src, dst), info in sorted(edge_agg.items()):
        in_cycle = (src, dst) in cycle_edges
        in_smurf = (src, dst) in smurf_edges
        in_hub = (src, dst) in hub_edges
        edge_rows.append(
            {
                "source": src,
                "target": dst,
                "amount_cents": int(info["amount_cents"]),
                "tx_count": int(info["tx_count"]),
                "is_cycle": in_cycle,
                "is_smurf": in_smurf,
                "is_mule": in_hub,
                "last_tx_at": info["last_tx_at"],
            }
        )

    # Preserve analyst triage status & notes on matching alert IDs
    for a in alerts_payload:
        prev = existing_alerts.get(a["id"])
        if prev is not None:
            a["status"] = prev.status
            a["notes"] = getattr(prev, "notes", "") or ""
        else:
            a["notes"] = ""

    # Sort alerts by severity/risk descending
    alerts_payload.sort(key=lambda a: a["risk_score"], reverse=True)

    if persist_alerts:
        now = datetime.now(timezone.utc)
        await session.execute(delete(FraudAlert))
        for a in alerts_payload:
            session.add(
                FraudAlert(
                    id=a["id"],
                    pattern_type=a["pattern_type"],
                    severity=a["severity"],
                    risk_score=a["risk_score"],
                    involved_accounts_json=json.dumps(a["involved_accounts"]),
                    evidence_summary=a["evidence_summary"],
                    total_exposure_cents=a["total_exposure_cents"],
                    status=a["status"],
                    notes=a["notes"],
                    detected_at=now,
                    updated_at=now,
                )
            )
        await session.commit()

    open_statuses = {"OPEN", "INVESTIGATING"}
    total_exposure = sum(a["total_exposure_cents"] for a in alerts_payload if a["status"] in open_statuses)
    return {
        "nodes": node_rows,
        "edges": edge_rows,
        "cycles": detected_cycles,
        "alerts": [
            {
                **a,
                "detected_at": datetime.now(timezone.utc).isoformat(),
            }
            for a in alerts_payload
        ],
        "rules": {
            "smurf_min_cents": smurf_min,
            "smurf_max_cents": smurf_max,
            "smurf_min_count": smurf_cnt,
            "cycle_min_len": cyc_min,
            "cycle_max_len": cyc_max,
            "mule_min_shared": mule_min,
            "auto_hold_score": float(rules.auto_hold_score) if rules else 65.0,
            "maker_checker_cents": int(rules.maker_checker_cents) if rules else 2_500_000,
        },
        "summary": {
            "total_nodes": len(node_rows),
            "total_edges": len(edge_rows),
            "circular_rings_count": len(detected_cycles),
            "smurfing_alerts_count": sum(1 for a in alerts_payload if a["pattern_type"] == "SMURFING_STRUCTURING"),
            "mule_clusters_count": sum(1 for a in alerts_payload if a["pattern_type"] == "MULE_HUB_CLUSTER"),
            "open_alerts_count": sum(1 for a in alerts_payload if a["status"] in open_statuses),
            "total_exposure_cents": int(total_exposure),
            "high_risk_nodes_count": sum(1 for n in node_rows if n["risk_score"] >= 55),
            "frozen_accounts_count": sum(1 for n in node_rows if n["is_frozen"]),
        },
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }


async def build_sar_report(session: AsyncSession, alert_id: str) -> dict[str, Any] | None:
    """Build a structured FinCEN-style Suspicious Activity Report grounded strictly in database evidence."""
    alert = await session.get(FraudAlert, alert_id)
    if alert is None:
        # Refresh read-only graph fallback if alert hasn't been persisted yet
        graph = await analyze_fraud_graph(session, persist_alerts=False)
        found = next((a for a in graph["alerts"] if a["id"] == alert_id), None)
        if found is None:
            return None
        involved = found["involved_accounts"]
        pattern = found["pattern_type"]
        severity = found["severity"]
        risk_score = found["risk_score"]
        exposure = found["total_exposure_cents"]
        summary_text = found["evidence_summary"]
        status = found["status"]
        notes = found.get("notes", "")
    else:
        involved = json.loads(alert.involved_accounts_json)
        pattern = alert.pattern_type
        severity = alert.severity
        risk_score = alert.risk_score
        exposure = alert.total_exposure_cents
        summary_text = alert.evidence_summary
        status = alert.status
        notes = getattr(alert, "notes", "") or ""

    accts = (
        await session.execute(select(Account).where(Account.id.in_(involved)))
    ).scalars().all()
    txns = (
        await session.execute(
            select(JournalEntry)
            .where(
                JournalEntry.source_account_id.in_(involved)
                | JournalEntry.destination_account_id.in_(involved)
            )
            .order_by(JournalEntry.created_at.desc())
            .limit(20)
        )
    ).scalars().all()

    now_iso = datetime.now(timezone.utc).isoformat()
    report_lines = [
        f"# Suspicious Activity Report (SAR) Draft: {alert_id}",
        f"Generated: {now_iso}",
        f"Pattern: {pattern} | Severity: {severity} | Risk Score: {risk_score:.1f}/100 | Status: {status}",
        f"Total Flagged Exposure: USD {exposure / 100:,.2f}",
        "",
        "## Evidence Summary",
        summary_text,
    ]
    if notes:
        report_lines.extend(["", "## Analyst Notes", notes])
    report_lines.extend(["", "## Involved Accounts"])
    for a in accts:
        report_lines.append(
            f"- {a.id} ({a.name}, {a.country}) | Balance: ${a.balance_cents/100:,.2f} | Device: {a.device_fingerprint} | Frozen: {bool(getattr(a, 'is_frozen', False))}"
        )
    report_lines.extend(["", "## Related Ledger Activity (Latest 20)"])
    for t in txns:
        report_lines.append(
            f"- {t.reference} | {t.source_account_id} -> {t.destination_account_id} | ${t.total_amount_cents/100:,.2f} | {t.entry_type} | {t.created_at.isoformat() if t.created_at else ''}"
        )

    return {
        "alert_id": alert_id,
        "generated_at": now_iso,
        "pattern_type": pattern,
        "severity": severity,
        "risk_score": risk_score,
        "status": status,
        "total_exposure_usd": round(exposure / 100.0, 2),
        "involved_accounts": [
            {
                "id": a.id,
                "name": a.name,
                "country": a.country,
                "balance_cents": int(a.balance_cents),
                "device_fingerprint": a.device_fingerprint,
                "ip_subnet": a.ip_subnet,
                "is_frozen": bool(getattr(a, "is_frozen", False)),
            }
            for a in accts
        ],
        "related_transfers": [
            {
                "reference": t.reference,
                "source_account_id": t.source_account_id,
                "destination_account_id": t.destination_account_id,
                "amount_cents": int(t.total_amount_cents),
                "entry_type": t.entry_type,
                "created_at": t.created_at.isoformat() if t.created_at else "",
            }
            for t in txns
        ],
        "markdown": "\n".join(report_lines),
    }


def make_alert_id(prefix: str = "ALT") -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8].upper()}"
