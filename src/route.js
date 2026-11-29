// Walking directions: the shortest walk over the real footways, paths and streets of the map (A* search),
// drawn as a glowing yellow trail with arrows flowing towards the goal, with turn-by-turn steps and an indoor
// finish from the building's door, up the stairs to the room's floor and to the room itself.
import * as THREE from 'three';
import { project } from './proj.js';

const WALK = 1.35; // walking speed, m/s (about 4.9 km/h)
const OFF = 1.4; // cost factor for the bit off the network (lawns, courtyards, the gap to the door)
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtLen = (m) => (m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.max(5, Math.round(m / 5) * 5) + ' m');
const fmtTime = (s) => (s < 90 ? '1 min' : Math.round(s / 60) + ' min');

/** cost per metre by road class (0 motorway and 8/9 rail are not walkable) */
function factor(cls, sidewalk) {
  if (cls === 6 || cls === 7) return 1;
  if (cls === 4) return 1.05;
  if (cls === 5) return 1.1;
  if (cls >= 1 && cls <= 3) return sidewalk ? 1.1 : 1.6;
  return 0;
}

class Heap {
  constructor() { this.f = []; this.n = []; }
  get size() { return this.f.length; }
  push(f, n) {
    const F = this.f, N = this.n; let i = F.length; F.push(f); N.push(n);
    while (i > 0) { const p = (i - 1) >> 1; if (F[p] <= f) break; F[i] = F[p]; N[i] = N[p]; i = p; }
    F[i] = f; N[i] = n;
  }
  pop() {
    const F = this.f, N = this.n, top = N[0]; this.lastF = F[0];
    const lf = F.pop(), ln = N.pop(), L = F.length;
    if (L) {
      let i = 0;
      for (;;) { let c = 2 * i + 1; if (c >= L) break; if (c + 1 < L && F[c + 1] < F[c]) c++; if (F[c] >= lf) break; F[i] = F[c]; N[i] = N[c]; i = c; }
      F[i] = lf; N[i] = ln;
    }
    return top;
  }
}

/** the walking network: one node per shared OSM vertex, one edge per way segment */
export class WalkGraph {
  constructor(ways) {
    this.ways = ways;
    const key = new Map(), X = [], Z = [], eA = [], eB = [], eL = [], eC = [], eW = [];
    const node = (x, z) => { const k = Math.round(x * 5) + ',' + Math.round(z * 5); let i = key.get(k); if (i === undefined) { i = X.length; X.push(x); Z.push(z); key.set(k, i); } return i; };
    ways.forEach((w, wi) => {
      const f = factor(w[0], w[6]); if (!f) return;
      const p = w[3];
      let a = node(p[0], p[1]);
      for (let i = 2; i < p.length; i += 2) {
        const b = node(p[i], p[i + 1]); if (b === a) continue;
        const l = Math.hypot(X[b] - X[a], Z[b] - Z[a]);
        eA.push(a); eB.push(b); eL.push(l); eC.push(l * f); eW.push(wi); a = b;
      }
    });
    this.n = X.length; this.X = Float64Array.from(X); this.Z = Float64Array.from(Z);
    // close small gaps: a dead end within 6 m of another node gets joined to it (tunnels and plazas leave such gaps)
    const deg = new Uint16Array(this.n); for (let e = 0; e < eA.length; e++) { deg[eA[e]]++; deg[eB[e]]++; }
    const CS = 12, ng = new Map(), nk = (x, z) => Math.floor(x / CS) + ',' + Math.floor(z / CS);
    for (let i = 0; i < this.n; i++) { const k = nk(X[i], Z[i]); (ng.get(k) || ng.set(k, []).get(k)).push(i); }
    for (let i = 0; i < this.n; i++) {
      if (deg[i] !== 1) continue;
      let best = -1, bd = 6;
      const gx = Math.floor(X[i] / CS), gz = Math.floor(Z[i] / CS);
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const j of ng.get(gx + dx + ',' + (gz + dz)) || []) {
        if (j === i) continue; const d = Math.hypot(X[j] - X[i], Z[j] - Z[i]); if (d < bd && d > 0.05) { bd = d; best = j; }
      }
      if (best >= 0) { eA.push(i); eB.push(best); eL.push(bd); eC.push(bd * OFF); eW.push(-1); }
    }
    this.eA = Int32Array.from(eA); this.eB = Int32Array.from(eB); this.eL = Float64Array.from(eL); this.eC = Float64Array.from(eC); this.eW = Int32Array.from(eW);
    // adjacency (CSR)
    const cnt = new Int32Array(this.n + 1); for (let e = 0; e < eA.length; e++) { cnt[eA[e] + 1]++; cnt[eB[e] + 1]++; }
    for (let i = 0; i < this.n; i++) cnt[i + 1] += cnt[i];
    this.off = cnt; this.adj = new Int32Array(cnt[this.n]); const fill = cnt.slice(0, this.n);
    for (let e = 0; e < eA.length; e++) { this.adj[fill[eA[e]]++] = e; this.adj[fill[eB[e]]++] = e; }
    // segment grid for snapping points onto the network
    this.SC = 30; this.sg = new Map();
    for (let e = 0; e < eA.length; e++) {
      const ax = X[eA[e]], az = Z[eA[e]], bx = X[eB[e]], bz = Z[eB[e]], k = Math.max(1, Math.ceil(eL[e] / 10)), seen = new Set();
      for (let j = 0; j <= k; j++) {
        const c = Math.floor((ax + ((bx - ax) * j) / k) / this.SC) + ',' + Math.floor((az + ((bz - az) * j) / k) / this.SC);
        if (seen.has(c)) continue; seen.add(c); (this.sg.get(c) || this.sg.set(c, []).get(c)).push(e);
      }
    }
  }
  other(e, n) { return this.eA[e] === n ? this.eB[e] : this.eA[e]; }
  /** the nearest few segments to a point: [{e, t, px, pz, d}] */
  nearEdges(x, z, maxR = 150, k = 3) {
    const out = [], seen = new Set(), gx = Math.floor(x / this.SC), gz = Math.floor(z / this.SC), R = Math.ceil(maxR / this.SC);
    for (let r = 0; r <= R; r++) {
      for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        for (const e of this.sg.get(gx + dx + ',' + (gz + dz)) || []) {
          if (seen.has(e)) continue; seen.add(e);
          const ax = this.X[this.eA[e]], az = this.Z[this.eA[e]], bx = this.X[this.eB[e]], bz = this.Z[this.eB[e]], vx = bx - ax, vz = bz - az, l2 = vx * vx + vz * vz || 1;
          const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / l2)), px = ax + vx * t, pz = az + vz * t, d = Math.hypot(x - px, z - pz);
          if (d <= maxR) out.push({ e, t, px, pz, d });
        }
      }
      // a ring further out can only hold segments farther than (r - 1) cells: stop once we have enough closer ones
      if (out.length >= k) { out.sort((a, b) => a.d - b.d); if (out[k - 1].d <= r * this.SC) break; }
    }
    return out.sort((a, b) => a.d - b.d).slice(0, k);
  }
  /**
   * network entry points for a place. pts: [[x, z, bias]] points the walk may start or end at (a spot, or samples
   * along a building's walls); returns [{n, cost, via}] where via are the off-network points (place -> network)
   */
  entries(pts, maxR) {
    const best = new Map();
    for (const [x, z, bias = 0] of pts) {
      for (const h of this.nearEdges(x, z, maxR, 2)) {
        const base = h.d * OFF + bias, e = h.e;
        for (const [n, along] of [[this.eA[e], h.t * this.eC[e]], [this.eB[e], (1 - h.t) * this.eC[e]]]) {
          const cost = base + along, o = best.get(n);
          if (!o || cost < o.cost) best.set(n, { n, cost, via: [[x, z], [h.px, h.pz]] });
        }
      }
    }
    return [...best.values()];
  }
  /** A* from any source entry to any target entry; returns { nodes, edges, src, dst, cost } or null */
  search(src, dst) {
    if (!src.length || !dst.length) return null;
    const { X, Z, off, adj, eC } = this, N = this.n;
    const g = new Float64Array(N).fill(Infinity), pe = new Int32Array(N).fill(-1), closed = new Uint8Array(N), srcOf = new Map();
    let cx = 0, cz = 0; for (const c of dst) { cx += X[c.n]; cz += Z[c.n]; } cx /= dst.length; cz /= dst.length;
    let rad = 0; for (const c of dst) rad = Math.max(rad, Math.hypot(X[c.n] - cx, Z[c.n] - cz));
    const h = (n) => Math.max(0, Math.hypot(X[n] - cx, Z[n] - cz) - rad);
    const T = new Map(dst.map((c) => [c.n, c])), heap = new Heap();
    for (const c of src) if (c.cost < g[c.n]) { g[c.n] = c.cost; srcOf.set(c.n, c); heap.push(c.cost + h(c.n), c.n); }
    let best = Infinity, bestN = -1;
    while (heap.size) {
      const n = heap.pop();
      if (heap.lastF >= best) break;
      if (closed[n]) continue; closed[n] = 1;
      const t = T.get(n); if (t && g[n] + t.cost < best) { best = g[n] + t.cost; bestN = n; }
      for (let k = off[n]; k < off[n + 1]; k++) {
        const e = adj[k], m = this.other(e, n), ng = g[n] + eC[e];
        if (ng < g[m]) { g[m] = ng; pe[m] = e; heap.push(ng + h(m), m); }
      }
    }
    if (bestN < 0) return null;
    const nodes = [bestN], edges = [];
    for (let n = bestN; pe[n] !== -1; ) { const e = pe[n]; edges.push(e); n = this.other(e, n); nodes.push(n); }
    nodes.reverse(); edges.reverse();
    return { nodes, edges, src: srcOf.get(nodes[0]), dst: T.get(bestN), cost: best };
  }
}

// ---------- turn-by-turn steps ----------
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const bearing = (dx, dz) => (Math.atan2(dx, -dz) * 180) / Math.PI; // 0 = north, 90 = east (z points south)
function turnWord(a) { // a: signed change of heading in degrees, + = right
  const s = Math.abs(a), side = a > 0 ? 'right' : 'left';
  if (s < 25) return 'Continue';
  if (s < 60) return 'Bear ' + side;
  if (s < 140) return 'Turn ' + side;
  return 'Turn sharp ' + side;
}

function labelOf(ways, names, w) {
  if (w < 0) return null;
  const r = ways[w], nm = r[7] >= 0 ? names[r[7]] : null;
  if (nm) return nm;
  return r[0] === 7 ? 'the footpath' : r[0] === 6 ? 'the pedestrian area' : r[0] === 5 ? 'the service road' : 'the street';
}

/** steps from the path: [{text, len, at: [x, z]}] */
function makeSteps(G, res, names) {
  const { nodes, edges } = res, X = G.X, Z = G.Z;
  const groups = [];
  edges.forEach((e, i) => {
    const lab = labelOf(G.ways, names, G.eW[e]), last = groups[groups.length - 1];
    if (last && (lab === null || last.lab === lab)) { last.len += G.eL[e]; last.end = i + 1; }
    else groups.push({ lab: lab || 'the path', len: G.eL[e], start: i, end: i + 1 });
  });
  // fold tiny pieces (a few metres of an other street at a junction) into their neighbours
  for (let i = 1; i < groups.length; ) {
    if (groups[i].len < 18 && i < groups.length - 1) { groups[i - 1].len += groups[i].len; groups[i - 1].end = groups[i].end; groups.splice(i, 1); }
    else if (groups[i].lab === groups[i - 1].lab) { groups[i - 1].len += groups[i].len; groups[i - 1].end = groups[i].end; groups.splice(i, 1); }
    else i++;
  }
  // heading leaving / reaching node index k, measured over ~15 m
  const head = (k, dir) => {
    let j = k, d = 0;
    while (d < 15 && j + dir >= 0 && j + dir < nodes.length) { d += Math.hypot(X[nodes[j + dir]] - X[nodes[j]], Z[nodes[j + dir]] - Z[nodes[j]]); j += dir; }
    if (j === k) return null;
    const a = dir > 0 ? nodes[k] : nodes[j], b = dir > 0 ? nodes[j] : nodes[k];
    return bearing(X[b] - X[a], Z[b] - Z[a]);
  };
  const steps = [];
  groups.forEach((g, i) => {
    const out = head(g.start, 1), at = [X[nodes[g.start]], Z[nodes[g.start]]];
    if (i === 0) { steps.push({ text: 'Head ' + COMPASS[Math.round((((out ?? 0) % 360) + 360) % 360 / 45) % 8] + ' on ' + g.lab, len: g.len, at }); return; }
    const inn = head(g.start, -1);
    let a = out != null && inn != null ? out - inn : 0; a = ((a + 540) % 360) - 180;
    const w = turnWord(a);
    steps.push({ text: w + ' onto ' + g.lab, len: g.len, at });
  });
  return steps;
}

// ---------- drawing ----------
const TRAIL_V = `attribute vec2 aSide; attribute float aU, aV; uniform float uHalf; varying float vU, vV;
  void main() { vU = aU; vV = aV; vec3 p = position; p.xz += aSide * aV * uHalf; gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`;
const TRAIL_F = `uniform float uTime, uNight, uAlpha, uHalf; varying float vU, vV;
  void main() {
    float s = abs(vV);
    float body = 1.0 - smoothstep(0.62, 1.0, s);
    float ch = fract((vU + s * uHalf * 1.3) / max(6.0, uHalf * 5.0) - uTime * 1.2);
    float arrow = smoothstep(0.0, 0.06, ch) * (1.0 - smoothstep(0.26, 0.34, ch)) * (1.0 - smoothstep(0.75, 0.95, s));
    vec3 col = mix(vec3(1.0, 0.80, 0.0), vec3(1.0, 1.0, 0.92), arrow * 0.9);
    float rim = smoothstep(0.55, 0.8, s) * (1.0 - smoothstep(0.8, 1.0, s));
    col = mix(col, vec3(0.07, 0.06, 0.02), rim * 0.85);
    gl_FragColor = vec4(col * (1.0 + uNight * 1.5), body * uAlpha);
  }`;
const BEAM_V = 'varying float vY; void main() { vY = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
const BEAM_F = 'uniform vec3 uCol; uniform float uTime; varying float vY; void main() { float a = pow(1.0 - vY, 1.6) * (0.75 + 0.25 * sin(uTime * 3.0 - vY * 9.0)); gl_FragColor = vec4(uCol * a, 0.0); }';

function textSprite(text, bg, fg) {
  const c = document.createElement('canvas'); c.width = 320; c.height = 88;
  const x = c.getContext('2d');
  x.fillStyle = bg; x.beginPath(); x.roundRect(4, 4, 312, 64, 32); x.fill();
  x.lineWidth = 4; x.strokeStyle = '#111'; x.stroke();
  x.beginPath(); x.moveTo(146, 66); x.lineTo(160, 86); x.lineTo(174, 66); x.fillStyle = bg; x.fill();
  let s = 50; do { x.font = s + 'px VT323, ui-monospace, monospace'; } while (x.measureText(text).width > 280 && (s -= 2) > 20);
  x.fillStyle = fg; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(text, 160, 38);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, transparent: true, sizeAttenuation: false }));
  sp.center.set(0.5, 0); sp.scale.set(0.16, 0.044, 1); sp.renderOrder = 20;
  return sp;
}

export class Route {
  /**
   * hooks: campus, labels, rowsOf(b) -> rings, showRoom(r) -> Promise, showBuilding(b) -> Promise, roomState() -> {x,z,y0,fh,stairs}|null,
   * flyTo(x, z, dist), here() -> [x, z], camera, controls
   */
  constructor(scene, world, data, hooks) {
    this.scene = scene; this.world = world; this.data = data; this.h = hooks;
    this.G = null; this.group = new THREE.Group(); this.group.name = 'route'; scene.add(this.group);
    this.U = { uTime: { value: 0 }, uNight: { value: 0 }, uAlpha: { value: 0.95 }, uHalf: { value: 1.4 } };
    this.UX = { uTime: this.U.uTime, uNight: this.U.uNight, uAlpha: { value: 0.32 }, uHalf: this.U.uHalf };
    this.BU = { uTime: this.U.uTime, uCol: { value: new THREE.Color('#FFD400') } };
    this.dest = null; this.from = null; this.res = null; this.picking = false; this.play = null; this.isOpen = false;
    this.buildPanel();
  }
  graph() { if (!this.G) { const t = performance.now(); this.G = new WalkGraph(this.data.roads.ways); this.buildMs = performance.now() - t; } return this.G; }

  // ---------- panel ----------
  buildPanel() {
    const el = (this.el = document.createElement('div')); el.id = 'route'; el.className = 'panel';
    el.innerHTML = `
      <div class="rt-h"><b>Directions</b><span class="rt-mode">on foot</span><button class="rt-x" title="Close directions (Esc)">✕</button></div>
      <div class="rt-f"><i class="rt-dot a"></i><input class="rt-from" placeholder="From: room, stop…" autocomplete="off"><button class="rt-me" title="Start from where you are (your location stays on this device)">Me</button><button class="rt-pick" title="Pick the start on the map">Pick</button></div>
      <div class="rt-sugg"></div>
      <p class="rt-fromnote"></p>
      <div class="rt-f"><i class="rt-dot b"></i><div class="rt-to"></div></div>
      <div class="rt-sum"></div>
      <ol class="rt-steps"></ol>
      <p class="rt-note">Walk on mapped footways and streets (OpenStreetMap). Building doors are not mapped, so the side nearest your room is used. “Me” uses your device's location; it never leaves this browser.</p>`;
    document.body.appendChild(el);
    const q = (s) => el.querySelector(s); this.q = q;
    q('.rt-x').onclick = () => this.close();
    q('.rt-pick').onclick = () => this.setPicking(!this.picking);
    q('.rt-me').onclick = () => this.locate(false);
    const inp = q('.rt-from');
    inp.addEventListener('input', () => this.suggest(inp.value));
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && this.sugg && this.sugg[0]) this.chooseFrom(this.sugg[0]); if (e.key === 'Escape') inp.blur(); });
    inp.addEventListener('blur', () => setTimeout(() => (q('.rt-sugg').innerHTML = ''), 150));
  }
  setPicking(on) {
    this.picking = on; this.q('.rt-pick').classList.toggle('on', on);
    document.body.classList.toggle('rt-picking', on);
    if (on) this.q('.rt-fromnote').textContent = 'Click anywhere on the map to start from there.';
    else this.noteFrom();
  }
  noteFrom() {
    const f = this.from;
    this.q('.rt-fromnote').textContent = !f ? '' : f.gps ? 'From your location' + (this.me ? ' (accurate to ±' + Math.round(this.me.acc) + ' m)' : '') : 'From ' + f.label;
    this.q('.rt-me').classList.toggle('on', !!(f && f.gps));
  }

  // ---------- start from your location (browser geolocation; nothing is sent anywhere) ----------
  locate(auto) {
    if (!navigator.geolocation) { if (!auto) this.q('.rt-fromnote').textContent = 'This browser cannot tell your location. Use “Pick” instead.'; return; }
    if (!auto) { this.q('.rt-fromnote').textContent = 'Finding your location…'; this.wantGps = true; }
    if (this.watch != null) { if (this.me) this.onPos(null); return; }
    this.watch = navigator.geolocation.watchPosition((p) => this.onPos(p), (e) => {
      this.stopWatch();
      if (!this.wantGps) return;
      this.wantGps = false;
      this.q('.rt-fromnote').textContent = e.code === 1 ? 'Location is blocked. Allow it for this site, or use “Pick”.' : 'Could not get your location. Try again outside, or use “Pick”.';
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
  }
  stopWatch() { if (this.watch != null) navigator.geolocation.clearWatch(this.watch); this.watch = null; }
  /** a new position fix (p = null: use the last one) */
  onPos(p) {
    if (p) {
      const [x, z] = project(p.coords.latitude, p.coords.longitude), e = this.data.meta.ext;
      if (!(x > e.minX && x < e.maxX && z > e.minZ && z < e.maxZ)) {
        this.stopWatch(); this.me = null; this.drawMe();
        { this.wantGps = false; this.q('.rt-me').classList.remove('on'); this.q('.rt-fromnote').textContent = 'You are outside the map (' + (Math.hypot(x, z) / 1000).toFixed(0) + ' km from the centre). Use “Pick” to choose a start.'; }
        return;
      }
      this.me = { x, z, acc: p.coords.accuracy || 30 };
      this.drawMe();
    }
    if (!this.me) return;
    const f = this.from, { x, z } = this.me;
    // follow the user: start from here when asked, and re-route once they have walked 35 m from the last start
    if (this.wantGps || (f && f.gps && Math.hypot(f.x - x, f.z - z) > 35)) {
      const first = this.wantGps; this.wantGps = false;
      this.from = { label: 'your location', gps: true, x, z }; this.q('.rt-from').value = ''; this.setPicking(false);
      if (this.dest) { if (first) this.compute(); else this.computeQuiet(); } else this.noteFrom();
      if (first && !this.dest) this.h.flyTo(x, z, 260);
    } else this.noteFrom();
  }
  /** re-route without moving the camera (while walking) */
  computeQuiet() { this.quiet = true; this.compute(); }
  /** the blue "you are here" dot with its accuracy circle */
  drawMe() {
    if (!this.meG) {
      const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d');
      x.beginPath(); x.arc(32, 32, 26, 0, 7); x.fillStyle = '#fff'; x.fill(); x.beginPath(); x.arc(32, 32, 19, 0, 7); x.fillStyle = '#2f8cff'; x.fill();
      const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
      const dot = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
      dot.scale.set(0.035, 0.035, 1); dot.renderOrder = 21;
      const ring = new THREE.Mesh(new THREE.CircleGeometry(1, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#2f8cff', transparent: true, opacity: 0.22, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 }));
      ring.renderOrder = 10;
      this.meG = new THREE.Group(); this.meG.add(ring, dot); this.meG.traverse((o) => (o.frustumCulled = false)); this.meRing = ring; this.meDot = dot;
      this.scene.add(this.meG);
    }
    this.meG.visible = !!this.me;
    if (!this.me) return;
    const y = this.world.surfaceAt(this.me.x, this.me.z);
    this.meG.position.set(this.me.x, y + 0.45, this.me.z);
    const r = Math.max(3, Math.min(150, this.me.acc)); this.meRing.scale.set(r, 1, r);
    this.meDot.position.y = 1.2;
  }
  /** start suggestions: rooms, TU buildings, stops and places */
  suggest(text) {
    const box = this.q('.rt-sugg'); box.innerHTML = ''; this.sugg = [];
    const t = text.trim().toLowerCase(); if (t.length < 2) return;
    const out = [], campus = this.h.campus;
    if (campus && /\d/.test(t)) for (const r of campus.searchRooms(t).slice(0, 3)) { const b = campus.byId(r.id); out.push({ label: b.code + ' ' + r.ref, sub: b.name + ' · Etage ' + r.level, b }); }
    if (campus) for (const b of campus.data.buildings) if (b.id === t || b.code.toLowerCase() === t || b.name.toLowerCase().includes(t)) { out.push({ label: b.name, sub: 'TU Dresden · ' + b.code, b }); if (out.length > 5) break; }
    for (const l of this.h.labels) {
      if (out.length > 6) break;
      if (l.k === 'campus' || l.k === 'room' || !l.n.toLowerCase().includes(t)) continue;
      out.push({ label: l.n, sub: { stop: 'Tram stop', station: 'Station', poi: 'Landmark', street: 'Street', district: 'District' }[l.k] || 'Place', x: l.x, z: l.z });
    }
    this.sugg = out.slice(0, 7);
    for (const s of this.sugg) {
      const d = document.createElement('button'); d.innerHTML = '<b>' + esc(s.label) + '</b><small>' + esc(s.sub) + '</small>';
      d.onmousedown = (e) => { e.preventDefault(); this.chooseFrom(s); };
      box.appendChild(d);
    }
  }
  chooseFrom(s) {
    this.q('.rt-sugg').innerHTML = ''; this.q('.rt-from').value = s.label; this.q('.rt-from').blur();
    this.from = s.b ? { label: s.label, rings: this.h.rowsOf(s.b), b: s.b, picked: true } : { label: s.label, x: s.x, z: s.z, picked: true }; this.wantGps = false;
    this.setPicking(false); this.compute();
  }
  pickAt(x, z) { this.wantGps = false; this.from = { label: 'the point you picked', x, z, picked: true }; this.q('.rt-from').value = ''; this.setPicking(false); this.compute(); }
  open() {
    this.isOpen = true; this.el.classList.add('on');
    if (!this.triedAuto && !this.from && navigator.permissions) { // already allowed for this site: start from where you are
      this.triedAuto = true;
      navigator.permissions.query({ name: 'geolocation' }).then((s) => { if (s.state === 'granted' && (!this.from || !this.from.picked)) this.locate(false); }).catch(() => {});
    }
  }
  close() {
    if (!this.isOpen) return;
    this.isOpen = false; this.el.classList.remove('on'); this.setPicking(false); this.play = null; this.clear(); this.dest = null; this.res = null;
    this.stopWatch(); this.wantGps = false; this.me = null; this.drawMe(); this.triedAuto = false; if (this.from && this.from.gps) this.from = null;
  }

  // ---------- targets ----------
  /** route to a room: shows it in 3D first (floor + room), then walks to its building */
  async toRoom(r) {
    const campus = this.h.campus, b = campus.byId(r.id); if (!b) return;
    this.dest = { r, b }; this.open(); this.ensureFrom();
    this.q('.rt-to').innerHTML = '<b>' + esc(b.code + ' ' + r.ref) + '</b><small>' + esc(b.name) + ' · Etage ' + r.level + '</small>';
    this.busy();
    await this.h.showRoom(r);
    this.h.campus.close(true); // the route needs the space; the room stays highlighted
    if (this.dest && this.dest.r === r) this.compute();
  }
  async toBuilding(b) {
    this.dest = { b }; this.open(); this.ensureFrom();
    this.q('.rt-to').innerHTML = '<b>' + esc(b.name) + '</b><small>TU Dresden · ' + esc(b.code) + '</small>';
    this.busy();
    await this.h.showBuilding(b);
    this.h.campus.close(true);
    if (this.dest && this.dest.b === b && !this.dest.r) this.compute();
  }
  ensureFrom() { if (!this.from) { const [x, z] = this.h.here(); this.from = { label: 'the centre of your view', x, z }; } this.noteFrom(); }
  busy() { this.q('.rt-sum').innerHTML = '<span class="rt-wait">Finding the way…</span>'; this.q('.rt-steps').innerHTML = ''; }

  /** wall samples of a building: [[x, z, bias]] every ~8 m */
  wallPts(rings, biasFn) {
    const pts = [];
    for (const r of rings) for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const ax = r[j], az = r[j + 1], bx = r[i], bz = r[i + 1], k = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 8));
      for (let s = 0; s < k; s++) { const x = ax + ((bx - ax) * (s + 0.5)) / k, z = az + ((bz - az) * (s + 0.5)) / k; pts.push([x, z, biasFn ? biasFn(x, z) : 0]); }
    }
    if (pts.length > 260) { const st = pts.length / 260; return Array.from({ length: 260 }, (_, i) => pts[Math.floor(i * st)]); }
    return pts;
  }
  compute() {
    if (!this.dest || !this.from) return;
    this.busy();
    setTimeout(() => this.computeNow(), 20); // let the panel paint "Finding the way…" (the first run builds the network)
  }
  computeNow() {
    const G = this.graph(), d = this.dest, b = d.b;
    const t0 = performance.now();
    const room = d.r && !d.r.unplaced && !d.r.estimated ? this.h.roomState() : null;
    const rings = this.h.rowsOf(b);
    // indoor distance from a door at (x, z) to the room: via the nearest stairs when the room is upstairs/downstairs
    const stair = room && room.stairs.length && d.r.level !== 0 ? room.stairs.reduce((p, s) => (Math.hypot(s[0] - room.x, s[1] - room.z) < Math.hypot(p[0] - room.x, p[1] - room.z) ? s : p)) : null;
    const inside = (x, z) => (room ? (stair ? Math.hypot(stair[0] - x, stair[1] - z) + Math.hypot(room.x - stair[0], room.z - stair[1]) : Math.hypot(room.x - x, room.z - z)) : 0);
    let dstPts = rings.length ? this.wallPts(rings, inside) : b.pts.map(([x, z]) => [x, z, 0]);
    let dst = G.entries(dstPts, 45); if (!dst.length) dst = G.entries(dstPts, 160);
    const f = this.from;
    const srcPts = f.rings && f.rings.length ? this.wallPts(f.rings) : f.b ? f.b.pts.map(([x, z]) => [x, z, 0]) : [[f.x, f.z, 0]];
    let src = G.entries(srcPts, 60); if (!src.length) src = G.entries(srcPts, 300);
    const res = G.search(src, dst);
    this.ms = performance.now() - t0;
    if (!res) { this.clear(); this.q('.rt-sum').innerHTML = '<span class="rt-err">No walking route found from there. Try another start point.</span>'; return; }
    // the full outdoor line: start -> network ... network -> door
    const pts = [...res.src.via.map((p) => p.slice())];
    for (const n of res.nodes) pts.push([G.X[n], G.Z[n]]);
    for (const p of [...res.dst.via].reverse()) pts.push(p.slice());
    const clean = [pts[0]]; for (const p of pts) { const l = clean[clean.length - 1]; if (Math.hypot(p[0] - l[0], p[1] - l[1]) > 0.3) clean.push(p); }
    let outLen = 0; for (let i = 1; i < clean.length; i++) outLen += Math.hypot(clean[i][0] - clean[i - 1][0], clean[i][1] - clean[i - 1][1]);
    const door = clean[clean.length - 1];
    // indoor finish
    let indoor = null, inLen = 0;
    if (room) {
      const yDoor = this.world.surfaceAt(door[0], door[1]) + 0.5, yG = 0.6, yR = room.y0 + 0.6;
      indoor = stair ? [[door[0], yDoor, door[1]], [stair[0], yG, stair[1]], [stair[0], yR, stair[1]], [room.x, yR, room.z]] : [[door[0], yDoor, door[1]], [room.x, yR, room.z]];
      for (let i = 1; i < indoor.length; i++) inLen += Math.hypot(indoor[i][0] - indoor[i - 1][0], indoor[i][2] - indoor[i - 1][2]);
    }
    const lvl = d.r ? d.r.level : 0, secs = (outLen + inLen) / WALK + Math.abs(lvl) * 14 + (d.r ? 20 : 0);
    const steps = makeSteps(G, res, this.data.roads.names);
    if (steps.length && res.src.via.length && Math.hypot(res.src.via[0][0] - res.src.via[1][0], res.src.via[0][1] - res.src.via[1][1]) > 12) steps.unshift({ text: 'Walk to ' + steps[0].text.replace(/^Head \S+ on /, ''), len: Math.hypot(res.src.via[0][0] - res.src.via[1][0], res.src.via[0][1] - res.src.via[1][1]), at: res.src.via[0] });
    steps.push({ text: 'Arrive at ' + b.name + ' (' + b.code + ')', len: 0, at: door, arrive: true });
    if (d.r) {
      const ref = d.r.ref;
      if (d.r.unplaced || d.r.estimated) steps.push({ text: (lvl === 0 ? 'Room ' + ref + ' is on the ground floor (Etage 0)' : 'Go ' + (lvl > 0 ? 'up' : 'down') + ' to Etage ' + lvl + ', room ' + ref) + '. It is not drawn in 3D: check the floor plan.', len: 0, at: door, indoor: true });
      else if (lvl === 0) steps.push({ text: 'Room ' + ref + ' is on the ground floor', len: inLen, at: [room.x, room.z], indoor: true });
      else steps.push({ text: 'Take the stairs ' + (lvl > 0 ? 'up' : 'down') + ' to Etage ' + lvl + ', then to room ' + ref, len: inLen, at: [room.x, room.z], indoor: true });
    }
    this.res = { pts: clean, outLen, inLen, secs, steps, indoor, door, room };
    this.draw();
    this.render();
    if (!this.quiet) this.fit();
    this.quiet = false;
  }
  render() {
    const r = this.res, sum = this.q('.rt-sum');
    sum.innerHTML = '<b>' + fmtTime(r.secs) + '</b><span>' + fmtLen(r.outLen + r.inLen) + ' walk</span><button class="chip on rt-play">Walk it</button>';
    sum.querySelector('.rt-play').onclick = () => this.startPlay();
    const ol = this.q('.rt-steps'); ol.innerHTML = '';
    for (const s of r.steps) {
      const li = document.createElement('li'); if (s.arrive) li.className = 'arr'; if (s.indoor) li.className = 'in';
      li.innerHTML = '<span>' + esc(s.text) + '</span>' + (s.len > 0 ? '<small>' + fmtLen(s.len) + '</small>' : '');
      li.onclick = () => this.h.flyTo(s.at[0], s.at[1], s.indoor ? 90 : 170);
      ol.appendChild(li);
    }
  }
  fit() {
    const p = this.res.pts; let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of p) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    const span = Math.max(x1 - x0, z1 - z0);
    this.h.flyTo((x0 + x1) / 2, (z0 + z1) / 2, Math.max(200, Math.min(5200, span * 1.55 + 140)));
  }

  // ---------- 3D ----------
  clear() {
    for (const o of [...this.group.children]) { this.group.remove(o); o.geometry && o.geometry.dispose(); if (o.material) { o.material.map && o.material.map.dispose(); o.material.dispose(); } }
  }
  draw() {
    this.clear();
    const { pts, indoor, door } = this.res, W = this.world;
    // resample every 2.5 m so the trail follows the ground, with distance along it for the arrows
    const S = []; let u = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i], [bx, bz] = pts[i + 1], l = Math.hypot(bx - ax, bz - az), k = Math.max(1, Math.ceil(l / 2.5));
      for (let j = 0; j < k; j++) S.push([ax + ((bx - ax) * j) / k, az + ((bz - az) * j) / k, u + (l * j) / k]);
      u += l;
    }
    S.push([pts[pts.length - 1][0], pts[pts.length - 1][1], u]);
    this.samples = S; this.len = u;
    const n = S.length, pos = new Float32Array(n * 6), side = new Float32Array(n * 4), aU = new Float32Array(n * 2), aV = new Float32Array(n * 2), idx = [];
    for (let i = 0; i < n; i++) {
      const p = S[Math.max(0, i - 1)], q = S[Math.min(n - 1, i + 1)]; let tx = q[0] - p[0], tz = q[1] - p[1]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
      const y = W.surfaceAt(S[i][0], S[i][1]) + 0.32;
      for (let s = 0; s < 2; s++) {
        const v = i * 2 + s; pos[v * 3] = S[i][0]; pos[v * 3 + 1] = y; pos[v * 3 + 2] = S[i][1];
        side[v * 2] = -tz; side[v * 2 + 1] = tx; aU[v] = S[i][2]; aV[v] = s ? 1 : -1;
      }
      if (i < n - 1) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aSide', new THREE.BufferAttribute(side, 2));
    g.setAttribute('aU', new THREE.BufferAttribute(aU, 1)); g.setAttribute('aV', new THREE.BufferAttribute(aV, 1)); g.setIndex(idx);
    const mk = (U, depth, order) => {
      const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: U, vertexShader: TRAIL_V, fragmentShader: TRAIL_F, transparent: true, depthWrite: false, depthTest: depth, side: THREE.DoubleSide, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
      m.renderOrder = order; m.frustumCulled = false; this.group.add(m); return m;
    };
    mk(this.UX, false, 9); // faint copy seen through buildings
    mk(this.U, true, 10);
    // start and goal markers: light beams + labels
    const beam = (x, z, col, h) => {
      const geo = new THREE.CylinderGeometry(1.1, 1.1, h, 20, 1, true).translate(0, h / 2, 0);
      const m = new THREE.Mesh(geo, new THREE.ShaderMaterial({ uniforms: { uTime: this.U.uTime, uCol: { value: new THREE.Color(col) } }, vertexShader: BEAM_V, fragmentShader: BEAM_F, transparent: true, depthWrite: false, side: THREE.DoubleSide,
        blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor }));
      m.position.set(x, W.surfaceAt(x, z), z); m.renderOrder = 11; m.frustumCulled = false; this.group.add(m);
    };
    const [sx, sz] = pts[0];
    beam(sx, sz, '#ffffff', 45); beam(door[0], door[1], '#FFD400', 80);
    const sl = textSprite(this.from.gps ? 'YOU' : 'START', this.from.gps ? '#2f8cff' : '#ffffff', this.from.gps ? '#fff' : '#111'); sl.position.set(sx, W.surfaceAt(sx, sz) + 14, sz); this.group.add(sl);
    const d = this.dest, goal = d.r ? this.dest.b.code + ' ' + d.r.ref : d.b.code;
    const gl = textSprite(goal, '#FFD400', '#111'); gl.position.set(door[0], W.surfaceAt(door[0], door[1]) + 20, door[1]); this.group.add(gl);
    // indoor finish: a glowing tube from the door, up the stairs, to the room
    if (indoor) {
      const path = new THREE.CurvePath();
      for (let i = 1; i < indoor.length; i++) path.add(new THREE.LineCurve3(new THREE.Vector3(...indoor[i - 1]), new THREE.Vector3(...indoor[i])));
      const tube = new THREE.Mesh(new THREE.TubeGeometry(path, 24 * indoor.length, 0.45, 8, false), new THREE.MeshBasicMaterial({ color: '#38c8ff', transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, toneMapped: false }));
      tube.renderOrder = 17; tube.frustumCulled = false; this.group.add(tube);
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.9, 16, 12), new THREE.MeshBasicMaterial({ color: '#ffffff', depthTest: false, transparent: true, toneMapped: false }));
      ball.renderOrder = 18; this.group.add(ball); this.ball = ball; this.indoorPath = path;
    } else { this.ball = null; this.indoorPath = null; }
  }
  /** a point at distance s along the trail */
  at(s) {
    const S = this.samples; if (!S) return [0, 0];
    s = Math.max(0, Math.min(this.len, s));
    let lo = 0, hi = S.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[m][2] <= s) lo = m; else hi = m; }
    const a = S[lo], b = S[hi], k = b[2] > a[2] ? (s - a[2]) / (b[2] - a[2]) : 0;
    return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
  }

  // ---------- "Walk it": the camera follows the trail ----------
  startPlay() {
    if (!this.res) return;
    this.play = { s: 0, v: Math.max(18, Math.min(70, this.len / 22)) };
    this.h.stopTween && this.h.stopTween();
  }
  stopPlay() { if (!this.play) return false; this.play = null; return true; }
  /** called every frame; returns true while it drives the camera */
  update(dt, time, night) {
    this.U.uTime.value = time; this.U.uNight.value = night;
    const cam = this.h.camera, ctl = this.h.controls;
    if (this.group.children.length) this.U.uHalf.value = Math.max(1.3, Math.min(14, cam.position.distanceTo(ctl.target) * 0.0055));
    if (this.meRing && this.me) this.meRing.material.opacity = 0.16 + 0.1 * Math.sin(time * 3);
    if (this.ball && this.indoorPath) { const k = (time * 0.22) % 1; this.ball.position.copy(this.indoorPath.getPointAt(k)); }
    if (!this.play) return false;
    const P = this.play; P.s += dt * P.v;
    const [x, z] = this.at(P.s), [ax, az] = this.at(P.s + 30);
    let dx = ax - x, dz = az - z; const l = Math.hypot(dx, dz); if (l > 0.5) { dx /= l; dz /= l; P.dx = dx; P.dz = dz; } else { dx = P.dx ?? 0; dz = P.dz ?? 1; }
    const k = 1 - Math.exp(-dt * 2.5);
    ctl.target.x += (x - ctl.target.x) * k; ctl.target.z += (z - ctl.target.z) * k;
    const want = new THREE.Vector3(x - dx * 95, 70, z - dz * 95);
    cam.position.lerp(want, k);
    if (P.s >= this.len) {
      this.play = null;
      const r = this.res.room; if (r) this.h.flyTo(r.x, r.z, 80); else this.h.flyTo(this.res.door[0], this.res.door[1], 160);
    }
    return true;
  }
}
