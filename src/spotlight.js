// Spotlight for the TU building (or room) someone searched for: the building glows yellow with a light sweep
// running up its walls, crisp glowing outlines, a light beam into the sky and a pulse ring on the ground,
// while the rest of the city fades to grey so the eye lands on it at once.
import * as THREE from 'three';

const FILL_V = `varying vec3 vW; varying vec3 vN;
  void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vN = normal; gl_Position = projectionMatrix * viewMatrix * w; }`;
const FILL_F = `uniform float uTime, uNight, uH, uK, uFillK; uniform vec3 uCol; varying vec3 vW; varying vec3 vN;
  void main() {
    float h = clamp(vW.y / max(uH, 1.0), 0.0, 1.0);
    float sweep = smoothstep(0.0, 0.08, fract(h - uTime * 0.35)) * (1.0 - smoothstep(0.08, 0.2, fract(h - uTime * 0.35)));
    float roof = smoothstep(0.6, 0.95, abs(vN.y));
    float pulse = 0.5 + 0.5 * sin(uTime * 3.2);
    vec3 col = uCol * (0.85 + 0.25 * h) + vec3(1.0, 0.97, 0.8) * sweep * 0.9 + uCol * roof * 0.25;
    float a = (0.42 + 0.14 * pulse + 0.35 * sweep) * uK * uFillK;
    gl_FragColor = vec4(col * (1.0 + uNight * 0.45), a * (1.0 - 0.3 * uNight));
  }`;
const ADD = { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor };
const BEAM_F = `uniform vec3 uCol; uniform float uTime, uK, uNight, uFillK; varying vec2 vUv;
  void main() { float a = pow(1.0 - vUv.y, 1.4) * (0.7 + 0.3 * sin(uTime * 4.0 - vUv.y * 12.0)) * uK * (1.0 - 0.45 * uNight) * (0.25 + 0.75 * uFillK); gl_FragColor = vec4(uCol * a * 0.9, 0.0); }`;
const RING_F = `uniform vec3 uCol; uniform float uTime, uK, uNight; varying vec2 vUv;
  void main() {
    float r = length(vUv - 0.5) * 2.0, t = fract(uTime * 0.45);
    float wave = exp(-pow((r - t) * 9.0, 2.0)) * (1.0 - t);
    float rim = exp(-pow((r - 0.98) * 30.0, 2.0)) * 0.35;
    gl_FragColor = vec4(uCol * (wave * 0.8 + rim) * uK * (1.0 - 0.65 * uNight) * step(r, 1.0), 0.0);
  }`;
const UV_V = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';

export class Spotlight {
  /** world: needs U (building shader uniforms with uFocus / uFocusK) and groundY */
  constructor(scene, world) {
    this.scene = scene; this.world = world; this.group = new THREE.Group(); this.group.name = 'spotlight'; scene.add(this.group);
    this.U = { uTime: { value: 0 }, uNight: { value: 0 }, uH: { value: 20 }, uK: { value: 0 }, uFillK: { value: 1 }, uCol: { value: new THREE.Color('#FFD400') } };
    this.k = 0; this.target = 0; this.roomG = null;
  }
  clear() {
    this.target = 0; this.k = 0; this.U.uK.value = 0; this.world.U.uFocusK.value = 0;
    for (const o of [...this.group.children]) { this.group.remove(o); o.traverse((q) => { q.geometry && q.geometry.dispose(); q.material && q.material.dispose(); }); }
  }
  /**
   * tris: flat triangle positions of the building's 3D model(s); rings: footprints; H: height
   */
  show(tris, rings, H) {
    this.clear();
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(tris, 3)); g.computeVertexNormals();
    this.U.uH.value = H;
    const fill = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: this.U, vertexShader: FILL_V, fragmentShader: FILL_F, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    fill.renderOrder = 8; this.group.add(fill);
    // outlines: sharp ones on top, faint ones visible through whatever stands in front
    const eg = new THREE.EdgesGeometry(g, 28);
    const lineFront = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: '#fff3a0', transparent: true, opacity: 0.95, toneMapped: false }));
    const lineBack = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: '#FFD400', transparent: true, opacity: 0.35, depthTest: false, toneMapped: false }));
    lineFront.renderOrder = 9; lineBack.renderOrder = 7; this.group.add(lineFront, lineBack); this.lines = [lineFront, lineBack];
    // centre and size of the footprint
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const r of rings) for (let i = 0; i < r.length; i += 2) { x0 = Math.min(x0, r[i]); x1 = Math.max(x1, r[i]); z0 = Math.min(z0, r[i + 1]); z1 = Math.max(z1, r[i + 1]); }
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, rad = Math.max(12, Math.hypot(x1 - x0, z1 - z0) / 2);
    const gy = Math.max(0, this.world.groundY(cx, cz));
    // light beam from the roof into the sky
    const bh = 160, beam = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 3.2, bh, 24, 1, true).translate(0, bh / 2, 0), new THREE.ShaderMaterial({ uniforms: this.U, vertexShader: UV_V, fragmentShader: BEAM_F, side: THREE.DoubleSide, toneMapped: false, ...ADD }));
    beam.position.set(cx, gy + H, cz); beam.renderOrder = 11; this.group.add(beam);
    // pulse ring on the ground around the building
    const ring = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ uniforms: this.U, vertexShader: UV_V, fragmentShader: RING_F, side: THREE.DoubleSide, toneMapped: false, ...ADD, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 }));
    ring.scale.set(rad * 2.9, 1, rad * 2.9); ring.position.set(cx, gy + 0.4, cz); ring.renderOrder = 10; this.group.add(ring);
    this.group.traverse((o) => (o.frustumCulled = false));
    // fade the rest of the city to grey (buildings within the footprint radius keep their colours)
    this.world.U.uFocus.value.set(cx, cz, rad);
    this.target = 1; this.k = 0;
    return { cx, cz, rad };
  }
  /** roomOn: a room is highlighted inside, so the building glow steps back to let it show */
  update(dt, time, night, roomOn = false) {
    this.U.uTime.value = time; this.U.uNight.value = night;
    this.U.uFillK.value += ((roomOn ? 0.16 : 1) - this.U.uFillK.value) * Math.min(1, dt * 4);
    this.k += (this.target - this.k) * Math.min(1, dt * 3.5);
    this.U.uK.value = this.k; this.world.U.uFocusK.value = this.k;
    const lf = 0.3 + 0.7 * this.U.uFillK.value, ln = 1 - 0.5 * night; // outlines step back at night and while a room shows
    if (this.lines) { this.lines[0].material.opacity = 0.95 * this.k * lf * ln; this.lines[1].material.opacity = 0.35 * this.k * lf * ln; }
  }
}
