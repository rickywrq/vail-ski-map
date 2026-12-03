/* Offline difficulty-aware ski & lift router (runs 100% locally on OSM GeoJSON).
 * Directed graph:
 *   - Ski runs: downhill directed edges, filtered by maxRank (1=green, 2=blue, 3=black, 4=double-black)
 *   - Lifts: uphill directed edges (bottom -> top), always allowed (rank 0)
 *   - Short transfer edges (<= 160 m at lift terminals, <= 60 m between adjacent run junctions)
 */
(() => {
  "use strict";

  const DIFF_RANK = {
    novice: 1,
    easy: 1,
    intermediate: 2,
    unknown: 2,
    advanced: 3,
    expert: 4
  };

  function distM(a, b) {
    const kx = Math.cos((((a[1] + b[1]) * 0.5) * Math.PI) / 180) * 111320;
    return Math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * 110540);
  }

  class MinHeap {
    constructor() { this.a = []; }
    push(item) {
      const a = this.a;
      a.push(item);
      let i = a.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (a[p][0] <= a[i][0]) break;
        [a[p], a[i]] = [a[i], a[p]];
        i = p;
      }
    }
    pop() {
      const a = this.a;
      if (!a.length) return null;
      const top = a[0];
      const last = a.pop();
      if (a.length) {
        a[0] = last;
        let i = 0;
        const n = a.length;
        while (true) {
          let s = i;
          const l = (i << 1) + 1, r = l + 1;
          if (l < n && a[l][0] < a[s][0]) s = l;
          if (r < n && a[r][0] < a[s][0]) s = r;
          if (s === i) break;
          [a[i], a[s]] = [a[s], a[i]];
          i = s;
        }
      }
      return top;
    }
    get size() { return this.a.length; }
  }

  function buildGraph(runs, lifts) {
    const nodes = [];
    const grid = new Map();
    const adj = [];

    const cellKey = (gx, gy) => `${gx},${gy}`;
    function getNode(pt) {
      const gx = Math.round(pt[0] / 0.00014);
      const gy = Math.round(pt[1] / 0.00011);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const list = grid.get(cellKey(gx + dx, gy + dy));
          if (!list) continue;
          for (const nid of list) {
            if (distM(nodes[nid], pt) <= 22) return nid;
          }
        }
      }
      const nid = nodes.length;
      nodes.push(pt);
      adj.push([]);
      const k = cellKey(gx, gy);
      let bucket = grid.get(k);
      if (!bucket) { bucket = []; grid.set(k, bucket); }
      bucket.push(nid);
      return nid;
    }

    function addEdge(u, v, cost, dist, kind, name, difficulty, rank, coords) {
      if (u === v) return;
      adj[u].push({ to: v, cost, dist, kind, name, difficulty, rank, coords });
    }

    for (const f of runs) {
      if (!f.geometry || f.geometry.type !== "LineString") continue;
      const p = f.properties || {};
      const c = f.geometry.coordinates;
      if (c.length < 2) continue;
      const diff = p.difficulty || "unknown";
      const rank = DIFF_RANK[diff] || 2;
      const nids = c.map(getNode);
      for (let i = 0; i < c.length - 1; i++) {
        const d = distM(c[i], c[i + 1]);
        addEdge(nids[i], nids[i + 1], d, d, "run", p.name || "", diff, rank, [c[i], c[i + 1]]);
      }
    }

    const liftTerminals = new Set();
    for (const f of lifts) {
      if (!f.geometry || f.geometry.type !== "LineString") continue;
      const p = f.properties || {};
      if (p.aerialway === "magic_carpet") continue;
      const c = f.geometry.coordinates;
      if (c.length < 2) continue;
      const u = getNode(c[0]);
      const v = getNode(c[c.length - 1]);
      let d = 0;
      for (let i = 0; i < c.length - 1; i++) d += distM(c[i], c[i + 1]);
      addEdge(u, v, d * 1.4 + 300, d, "lift", p.name || "Lift", "lift", 0, c);
      liftTerminals.add(u);
      liftTerminals.add(v);
    }

    const n = nodes.length;
    // Connect lift stations to nearby runs/lifts (up to 160 m walking/gliding)
    for (const u of liftTerminals) {
      const pu = nodes[u];
      const gx = Math.round(pu[0] / 0.00014);
      const gy = Math.round(pu[1] / 0.00011);
      for (let dx = -12; dx <= 12; dx++) {
        for (let dy = -12; dy <= 12; dy++) {
          const list = grid.get(cellKey(gx + dx, gy + dy));
          if (!list) continue;
          for (const v of list) {
            if (u === v) continue;
            const d = distM(pu, nodes[v]);
            if (d <= 160) {
              const cost = d * 4 + 60;
              addEdge(u, v, cost, d, "walk", "", "walk", 0, [pu, nodes[v]]);
              addEdge(v, u, cost, d, "walk", "", "walk", 0, [nodes[v], pu]);
            }
          }
        }
      }
    }

    // Bridge small run-to-run gaps (up to 60 m at trail intersections/catwalks)
    for (let u = 0; u < n; u++) {
      const pu = nodes[u];
      const gx = Math.round(pu[0] / 0.00014);
      const gy = Math.round(pu[1] / 0.00011);
      for (let dx = -4; dx <= 4; dx++) {
        for (let dy = -4; dy <= 4; dy++) {
          const list = grid.get(cellKey(gx + dx, gy + dy));
          if (!list) continue;
          for (const v of list) {
            if (v <= u) continue;
            const d = distM(pu, nodes[v]);
            if (d > 22 && d <= 60) {
              const cost = d * 4 + 40;
              addEdge(u, v, cost, d, "walk", "", "walk", 0, [pu, nodes[v]]);
              addEdge(v, u, cost, d, "walk", "", "walk", 0, [nodes[v], pu]);
            }
          }
        }
      }
    }

    return { nodes, adj };
  }

  function eligibleNodes(graph, pt, maxRank) {
    const { nodes, adj } = graph;
    const cands = [];
    for (let i = 0; i < nodes.length; i++) {
      const edges = adj[i];
      let ok = false;
      for (let j = 0; j < edges.length; j++) {
        if (edges[j].kind !== "walk" && edges[j].rank <= maxRank) { ok = true; break; }
      }
      if (ok) cands.push([distM(nodes[i], pt), i]);
    }
    cands.sort((a, b) => a[0] - b[0]);
    const picked = cands.filter((c) => c[0] <= 320).slice(0, 15);
    return picked.length ? picked : cands.slice(0, 3);
  }

  function goalNodes(graph, pt) {
    const { nodes } = graph;
    const cands = [];
    for (let i = 0; i < nodes.length; i++) {
      cands.push([distM(nodes[i], pt), i]);
    }
    cands.sort((a, b) => a[0] - b[0]);
    const near = cands.filter((c) => c[0] <= 220).slice(0, 15);
    if (near.length) return near;
    const wider = cands.filter((c) => c[0] <= 320).slice(0, 10);
    return wider.length ? wider : cands.slice(0, 3);
  }

  function runDijkstra(graph, startPt, endPt, maxRank) {
    const starts = eligibleNodes(graph, startPt, maxRank);
    const goalsList = goalNodes(graph, endPt);
    if (!starts.length || !goalsList.length) return null;

    const goals = new Set(goalsList.map((g) => g[1]));
    const { adj } = graph;
    const best = new Float64Array(adj.length).fill(Infinity);
    const prevNode = new Int32Array(adj.length).fill(-1);
    const prevEdge = new Array(adj.length);
    const pq = new MinHeap();

    for (const [d, s] of starts) {
      best[s] = d;
      pq.push([d, s]);
    }

    let hit = -1;
    while (pq.size) {
      const [cost, u] = pq.pop();
      if (cost > best[u]) continue;
      if (goals.has(u)) { hit = u; break; }
      const edges = adj[u];
      for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        if (e.rank > maxRank) continue;
        const nc = cost + e.cost;
        if (nc < best[e.to]) {
          best[e.to] = nc;
          prevNode[e.to] = u;
          prevEdge[e.to] = e;
          pq.push([nc, e.to]);
        }
      }
    }

    if (hit === -1) return null;

    // Reconstruct edges
    const edges = [];
    let cur = hit;
    while (prevNode[cur] !== -1) {
      edges.push(prevEdge[cur]);
      cur = prevNode[cur];
    }
    edges.reverse();

    const runFeatures = [];
    const liftFeatures = [];
    const rawSteps = [];
    let totalSkiM = 0;
    let totalLiftM = 0;
    let liftCount = 0;
    let maxRankUsed = 0;

    let curRunCoords = null;
    const flushRun = () => {
      if (curRunCoords && curRunCoords.length >= 2) {
        runFeatures.push({ type: "Feature", properties: { kind: "run" }, geometry: { type: "LineString", coordinates: curRunCoords } });
      }
      curRunCoords = null;
    };

    for (const e of edges) {
      if (e.kind === "lift") {
        flushRun();
        totalLiftM += e.dist;
        liftCount += 1;
        liftFeatures.push({ type: "Feature", properties: { kind: "lift", name: e.name }, geometry: { type: "LineString", coordinates: e.coords } });
        rawSteps.push({ kind: "lift", name: e.name, difficulty: "lift", rank: 0, dist: e.dist });
      } else if (e.kind === "run") {
        totalSkiM += e.dist;
        if (e.rank > maxRankUsed) maxRankUsed = e.rank;
        if (!curRunCoords) curRunCoords = [e.coords[0], e.coords[1]];
        else curRunCoords.push(e.coords[1]);
        const last = rawSteps[rawSteps.length - 1];
        if (last && last.kind === "run" && last.name === e.name && last.rank === e.rank) {
          last.dist += e.dist;
        } else {
          rawSteps.push({ kind: "run", name: e.name, difficulty: e.difficulty, rank: e.rank, dist: e.dist });
        }
      } else if (e.kind === "walk") {
        flushRun();
      }
    }
    flushRun();

    // Clean tiny unnamed connector segments (< 120 m) out of itinerary text
    const steps = [];
    for (const st of rawSteps) {
      if (st.kind === "run" && !st.name && st.dist < 120) continue;
      const label = st.name || (st.kind === "lift" ? "缆车" : "连接道");
      const prev = steps[steps.length - 1];
      if (prev && prev.kind === st.kind && prev.name === label) {
        prev.dist += st.dist;
        if (st.rank > prev.rank) { prev.rank = st.rank; prev.difficulty = st.difficulty; }
      } else {
        steps.push({ ...st, name: label });
      }
    }

    return {
      ok: true,
      maxRank,
      maxRankUsed,
      totalSkiM,
      totalLiftM,
      liftCount,
      steps,
      runFeatures,
      liftFeatures
    };
  }

  function findRoute(graph, startPt, endPt, maxRank) {
    const res = runDijkstra(graph, startPt, endPt, maxRank);
    if (res) return res;
    for (let r = maxRank + 1; r <= 4; r++) {
      if (runDijkstra(graph, startPt, endPt, r)) {
        return { ok: false, maxRank, fallbackRank: r };
      }
    }
    return { ok: false, maxRank, fallbackRank: null };
  }

  window.SkiRouter = { buildGraph, findRoute, DIFF_RANK };
})();
