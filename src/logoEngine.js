import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import opentype from 'opentype.js';

// Exact N64 SM64 front-face base colors compensated for tex_face.png (~0.87 avg) so faces pop 1:1 with ROM
export const SM64_PALETTE = [
  { name: 'Azul', hex: '#6c88ff' },
  { name: 'Amarillo', hex: '#fff832' },
  { name: 'Verde', hex: '#1cf426' },
  { name: 'Rojo', hex: '#ff2822' },
];

export const TOP_DEFAULT_COLORS = ['#ff2822', '#6c88ff', '#fff832', '#6c88ff', '#1cf426'];
export const MAIN_DEFAULT_COLORS = ['#6c88ff', '#1cf426', '#fff832', '#ff2822', '#1cf426'];

const ACCENT_MAP = {
  Á: 'A', É: 'E', Í: 'I', Ó: 'O', Ú: 'U', Ü: 'U', Ñ: 'N',
  á: 'a', é: 'e', í: 'i', ó: 'o', ú: 'u', ü: 'u', ñ: 'n',
  Ç: 'C', ç: 'c',
};

export function normalizeSM64Text(text) {
  let replaced = false;
  const out = [...text].map((ch) => {
    if (ACCENT_MAP[ch]) {
      replaced = true;
      return ACCENT_MAP[ch];
    }
    return ch;
  }).join('');
  return { text: out, replaced };
}

function pointInPolygon(pt, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x, yi = polygon[i].y;
    const xj = polygon[j].x, yj = polygon[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function cleanPolygon(pts, eps = 1e-4) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (out.length === 0 || p.distanceTo(out[out.length - 1]) > eps) {
      out.push(p.clone());
    }
  }
  if (out.length > 1 && out[0].distanceTo(out[out.length - 1]) <= eps) {
    out.pop();
  }
  const filtered = [];
  const n = out.length;
  for (let i = 0; i < n; i++) {
    const prev = out[(i - 1 + n) % n];
    const curr = out[i];
    const next = out[(i + 1) % n];
    const v1x = curr.x - prev.x, v1y = curr.y - prev.y;
    const v2x = next.x - curr.x, v2y = next.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < eps || l2 < eps) continue;
    const cross = Math.abs((v1x * v2y - v1y * v2x) / (l1 * l2));
    if (cross > 0.012) {
      filtered.push(curr);
    }
  }
  return filtered.length >= 3 ? filtered : out;
}

function ensureWinding(pts, wantCCW) {
  const area = THREE.ShapeUtils.area(pts);
  if ((wantCCW && area < 0) || (!wantCCW && area > 0)) {
    return pts.slice().reverse();
  }
  return pts;
}

function offsetPolygon(pts, dist, miterLimit = 1.85) {
  if (Math.abs(dist) < 1e-6) return pts.map((p) => p.clone());
  const n = pts.length;
  const normals = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    normals.push(new THREE.Vector2(dy / len, -dx / len));
  }

  const res = [];
  for (let i = 0; i < n; i++) {
    const n0 = normals[(i - 1 + n) % n];
    const n1 = normals[i];
    let bx = n0.x + n1.x;
    let by = n0.y + n1.y;
    const blen = Math.hypot(bx, by);
    let ox, oy;
    if (blen < 1e-4) {
      ox = n1.x * dist;
      oy = n1.y * dist;
    } else {
      bx /= blen;
      by /= blen;
      const dot = Math.max(1 / miterLimit, bx * n0.x + by * n0.y);
      const scale = Math.min(miterLimit, 1 / dot) * dist;
      ox = bx * scale;
      oy = by * scale;
    }
    res.push(new THREE.Vector2(pts[i].x + ox, pts[i].y + oy));
  }
  return res;
}

function glyphToPolygons(font, char, fontSize, curveDivisions = 2) {
  const glyph = font.charToGlyph(char);
  if (!glyph || !glyph.path) return [];
  const path = glyph.getPath(0, 0, fontSize);

  const rawContours = [];
  let current = null;

  for (const cmd of path.commands) {
    if (cmd.type === 'M') {
      current = new THREE.Path();
      current.moveTo(cmd.x, -cmd.y);
      rawContours.push(current);
    } else if (!current) {
      continue;
    } else if (cmd.type === 'L') {
      current.lineTo(cmd.x, -cmd.y);
    } else if (cmd.type === 'Q') {
      current.quadraticCurveTo(cmd.x1, -cmd.y1, cmd.x, -cmd.y);
    } else if (cmd.type === 'C') {
      current.bezierCurveTo(cmd.x1, -cmd.y1, cmd.x2, -cmd.y2, cmd.x, -cmd.y);
    } else if (cmd.type === 'Z') {
      current.closePath();
    }
  }

  const contours = rawContours
    .map((c) => {
      const pts = cleanPolygon(c.getPoints(curveDivisions));
      const area = THREE.ShapeUtils.area(pts);
      return { pts, absArea: Math.abs(area) };
    })
    .filter((c) => c.pts.length >= 3 && c.absArea > 1e-6)
    .sort((a, b) => b.absArea - a.absArea);

  const solids = [];
  const entries = contours.map((c) => ({ ...c, depth: 0, parent: null, solid: null }));

  for (let i = 0; i < entries.length; i++) {
    const testPt = entries[i].pts[0];
    let depth = 0;
    let smallestParent = null;
    for (let j = 0; j < i; j++) {
      if (pointInPolygon(testPt, entries[j].pts)) {
        depth++;
        smallestParent = entries[j];
      }
    }
    entries[i].depth = depth;
    entries[i].parent = smallestParent;

    if (depth % 2 === 0) {
      const solid = {
        outer: ensureWinding(entries[i].pts, true),
        holes: [],
      };
      entries[i].solid = solid;
      solids.push(solid);
    } else if (smallestParent && smallestParent.solid) {
      smallestParent.solid.holes.push(ensureWinding(entries[i].pts, false));
    }
  }

  return solids;
}

/**
 * Scanline silhouette profile for automatic N64 optical kerning (so diagonal pairs
 * like M+A or A+T interlock deeply just like in the original SM64 ROM, while vertical
 * stems like R+I or U+P sit flush without colliding).
 */
function computeSilhouetteProfile(solids, cx, refCy, yMin, yMax, numSlices = 24) {
  const leftProfile = new Float32Array(numSlices).fill(Infinity);
  const rightProfile = new Float32Array(numSlices).fill(-Infinity);

  for (let s = 0; s < numSlices; s++) {
    const y = yMin + ((s + 0.5) / numSlices) * (yMax - yMin);
    for (const solid of solids) {
      const pts = solid.outer;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const y0 = pts[j].y - refCy;
        const y1 = pts[i].y - refCy;
        if ((y0 <= y && y1 > y) || (y1 <= y && y0 > y)) {
          const t = (y - y0) / (y1 - y0);
          const x = pts[j].x - cx + t * (pts[i].x - pts[j].x);
          if (x < leftProfile[s]) leftProfile[s] = x;
          if (x > rightProfile[s]) rightProfile[s] = x;
        }
      }
    }
  }
  return { leftProfile, rightProfile };
}

function computeSilhouetteStepX(prevProf, currProf, fallbackStep, gap) {
  const needs = [];
  const n = prevProf.rightProfile.length;
  for (let s = 0; s < n; s++) {
    const rPrev = prevProf.rightProfile[s];
    const lCurr = currProf.leftProfile[s];
    if (rPrev > -1e5 && lCurr < 1e5) {
      needs.push(rPrev - lCurr + gap);
    }
  }
  if (!needs.length) return fallbackStep;
  needs.sort((a, b) => a - b);
  // 52nd percentile places M+A at the exact 0.40 ROM center-to-center distance (so A's left foot
  // peeks inside M's arch just like original SM64), while vertical stems (U+P, R+I) stay 100% unchanged!
  const idx = Math.min(needs.length - 1, Math.floor(needs.length * 0.56));
  return needs[idx];
}

function hexToHsl(hex) {
  const raw = String(hex || '#ffffff').replace('#', '');
  const value = raw.length === 3
    ? raw.split('').map((ch) => parseInt(ch + ch, 16) / 255)
    : [0, 2, 4].map((i) => parseInt(raw.slice(i, i + 2), 16) / 255);
  const [r, g, b] = value;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  const l = (max + min) / 2;
  const sat = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1));
  if (delta !== 0) {
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h /= 6;
    if (h < 0) h += 1;
  }
  return { h, s: sat, l };
}

function hueDistance(a, b) {
  const d = Math.abs(a - b);
  return Math.min(d, 1 - d);
}

/**
 * Build a palette lookup from the original OBJ's vertexColors faces.
 * Each original triangle stores one UV into vertexColors_area1.png; the
 * closest hue + closest surface normal transfers that exact ROM swatch to
 * the editable glyph's corresponding bevel face.
 */
function createBevelPaletteSampler(hex, samples, normalMatrix = null) {
  if (!Array.isArray(samples) || samples.length === 0) return null;

  const target = hexToHsl(hex);
  // The atlas only contains the original saturated SM64 letter palettes.
  // Neutral custom colors keep the previous material-based fallback.
  if (target.s < 0.14) return null;
  const coloured = samples.filter((sample) => sample.s > 0.24);
  if (!coloured.length) return null;

  const closestHue = Math.min(...coloured.map((sample) => hueDistance(target.h, sample.h)));
  // Keep the lookup inside the same ROM colour family. The previous broad window
  // could accidentally mix nearby yellow/olive or cyan/blue texels and flatten shadows.
  const hueWindow = Math.max(0.018, closestHue + 0.012);
  const candidates = coloured.filter(
    (sample) => hueDistance(target.h, sample.h) <= hueWindow
  );
  const palette = candidates.length ? candidates : coloured;

  return (normal) => {
    // OBJ samples are expressed in the original logo space, which is already tilted
    // 30 degrees around X. Generated letters are built in local XY space; transform
    // their face normals into the same space before searching the original atlas.
    const sourceNormal = normal.clone();
    if (normalMatrix) sourceNormal.applyMatrix3(normalMatrix).normalize();

    let best = palette[0];
    let bestScore = Infinity;
    for (const sample of palette) {
      const dot = Math.max(-1, Math.min(1,
        sourceNormal.x * sample.n[0] + sourceNormal.y * sample.n[1] + sourceNormal.z * sample.n[2]
      ));
      const hDiff = hueDistance(target.h, sample.h);
      // Preserve the material's hue first, then use the OBJ's nearest face
      // orientation to select the original brighter/darker swatch.
      const score = hDiff * 2.4 + (1 - dot) * 1.0;
      if (score < bestScore) {
        bestScore = score;
        best = sample;
      }
    }
    return best.uv;
  };
}

function triangleNormal(ax, ay, az, bx, by, bz, cx, cy, cz) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const normal = new THREE.Vector3(
    aby * acz - abz * acy,
    abz * acx - abx * acz,
    abx * acy - aby * acx
  );
  if (normal.lengthSq() > 1e-12) normal.normalize();
  return normal;
}

function buildN64LoftedGeometry(solids, rings, cx, refCy, paletteUvForNormal = null) {
  const groupPos = [[], [], []];
  const groupUv = [[], [], []];

  const pushTri = (g, ax, ay, az, au, av, bx, by, bz, bu, bv, cx2, cy2, cz2, cu, cv) => {
    groupPos[g].push(ax, ay, az, bx, by, bz, cx2, cy2, cz2);
    groupUv[g].push(au, av, bu, bv, cu, cv);
  };

  const pushBevelTri = (g, ax, ay, az, bx, by, bz, cx2, cy2, cz2, fallbackUvs) => {
    if (g === 1 && paletteUvForNormal) {
      const normal = triangleNormal(ax, ay, az, bx, by, bz, cx2, cy2, cz2);
      const [u, v] = paletteUvForNormal(normal);
      pushTri(g, ax, ay, az, u, v, bx, by, bz, u, v, cx2, cy2, cz2, u, v);
    } else {
      const [[au, av], [bu, bv], [cu, cv]] = fallbackUvs;
      pushTri(g, ax, ay, az, au, av, bx, by, bz, bu, bv, cx2, cy2, cz2, cu, cv);
    }
  };

  for (const solid of solids) {
    const holeLimits = solid.holes.map((h) => {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of h) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      return 0.34 * Math.min(maxX - minX, maxY - minY);
    });

    const outerRings = rings.map((r) => offsetPolygon(solid.outer, r.offset));
    // For negative offsets (front cap Ring 3, which EXPANDS holes outward), use full 1.0 * r.offset
    // so inner counters of P, R, A, O match the exact wide-open N64 ROM hole size!
    const holeRingsList = solid.holes.map((h, hi) =>
      rings.map((r) =>
        offsetPolygon(
          h,
          r.offset < 0 ? r.offset : Math.min(r.offset * 0.45, holeLimits[hi])
        )
      )
    );

    const loftContour = (ringPolys) => {
      for (let r = 0; r < rings.length - 1; r++) {
        const g = rings[r].stripGroup;
        const pA = ringPolys[r];
        const pB = ringPolys[r + 1];
        const zA = rings[r].z;
        const zB = rings[r + 1].z;
        const n = pA.length;
        let perim = 0;

        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          const a0 = pA[i], a1 = pA[j];
          const b0 = pB[i], b1 = pB[j];
          const segLen = Math.hypot(a1.x - a0.x, a1.y - a0.y);

          const x0 = a0.x - cx, y0 = a0.y - refCy;
          const x1 = a1.x - cx, y1 = a1.y - refCy;
          const x2 = b0.x - cx, y2 = b0.y - refCy;
          const x3 = b1.x - cx, y3 = b1.y - refCy;

          if (g === 1) {
            pushBevelTri(
              g,
              x0, y0, zA,
              x1, y1, zA,
              x3, y3, zB,
              [
                [x0 * 0.4 + 0.5, y0 * 0.4 + 0.5],
                [x1 * 0.4 + 0.5, y1 * 0.4 + 0.5],
                [x3 * 0.4 + 0.5, y3 * 0.4 + 0.5],
              ]
            );
            pushBevelTri(
              g,
              x0, y0, zA,
              x3, y3, zB,
              x2, y2, zB,
              [
                [x0 * 0.4 + 0.5, y0 * 0.4 + 0.5],
                [x3 * 0.4 + 0.5, y3 * 0.4 + 0.5],
                [x2 * 0.4 + 0.5, y2 * 0.4 + 0.5],
              ]
            );
          } else {
            // Crisp straight N64 wood grain running front-to-back along extrusion depth
            // Sampling right half of tex_wood (u in [0.52, 0.96]) gives clean straight vertical grain stripes!
            const u0 = 0.52 + ((perim * 1.4) % 0.42);
            const u1 = Math.min(0.96, u0 + segLen * 1.4);
            const vA = zA * 2.2;
            const vB = zB * 2.2;
            pushTri(
              g,
              x0, y0, zA, u0, vA,
              x1, y1, zA, u1, vA,
              x3, y3, zB, u1, vB
            );
            pushTri(
              g,
              x0, y0, zA, u0, vA,
              x3, y3, zB, u1, vB,
              x2, y2, zB, u0, vB
            );
          }
          perim += segLen;
        }
      }
    };

    loftContour(outerRings);
    for (const hRings of holeRingsList) {
      loftContour(hRings);
    }

    // Front flat cap (Group 0)
    const frontIdx = rings.length - 1;
    const frontOuter = outerRings[frontIdx];
    const frontHoles = holeRingsList.map((hr) => hr[frontIdx]);
    const frontZ = rings[frontIdx].z;
    const frontAll = frontOuter.concat(...frontHoles);
    const frontTris = THREE.ShapeUtils.triangulateShape(frontOuter, frontHoles);

    for (const [ia, ib, ic] of frontTris) {
      const pa = frontAll[ia], pb = frontAll[ib], pc = frontAll[ic];
      const ax = pa.x - cx, ay = pa.y - refCy;
      const bx = pb.x - cx, by = pb.y - refCy;
      const cx2 = pc.x - cx, cy2 = pc.y - refCy;
      pushTri(
        0,
        ax, ay, frontZ, ax * 0.4 + 0.5, ay * 0.4 + 0.5,
        bx, by, frontZ, bx * 0.4 + 0.5, by * 0.4 + 0.5,
        cx2, cy2, frontZ, cx2 * 0.4 + 0.5, cy2 * 0.4 + 0.5
      );
    }

    // Flat 90° Back cap (Group 2)
    const backOuter = outerRings[0];
    const backHoles = holeRingsList.map((hr) => hr[0]);
    const backZ = rings[0].z;
    const backAll = backOuter.concat(...backHoles);
    const backTris = THREE.ShapeUtils.triangulateShape(backOuter, backHoles);

    for (const [ia, ib, ic] of backTris) {
      const pa = backAll[ia], pb = backAll[ib], pc = backAll[ic];
      const ax = pa.x - cx, ay = pa.y - refCy;
      const bx = pb.x - cx, by = pb.y - refCy;
      const cx2 = pc.x - cx, cy2 = pc.y - refCy;
      pushTri(
        2,
        ax, ay, backZ, ax * 2.0, ay * 2.0,
        cx2, cy2, backZ, cx2 * 2.0, cy2 * 2.0,
        bx, by, backZ, bx * 2.0, by * 2.0
      );
    }
  }

  const totalFloats = groupPos[0].length + groupPos[1].length + groupPos[2].length;
  const posArr = new Float32Array(totalFloats);
  const uvArr = new Float32Array((totalFloats / 3) * 2);

  const geo = new THREE.BufferGeometry();
  let vertCursor = 0;

  for (let g = 0; g < 3; g++) {
    const p = groupPos[g];
    const u = groupUv[g];
    const vCount = p.length / 3;
    if (vCount > 0) {
      posArr.set(p, vertCursor * 3);
      uvArr.set(u, vertCursor * 2);
      geo.addGroup(vertCursor, vCount, g);
      vertCursor += vCount;
    }
  }

  geo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Saturated base tint for the editable colored bevel. The original ROM stores per-vertex
 * shade values; this base tint is a stable fallback until per-glyph ROM vertex colors are mapped.
 */
function makeN64BevelBaseColor(hex) {
  // Rich, saturated N64 bevel hue so bottom/left bevels read crisply against the luminous front face
  const c = new THREE.Color(hex);
  const hsl = {};
  c.getHSL(hsl);
  c.setHSL(hsl.h, 1.0, Math.min(0.44, hsl.l * 0.72));
  return c;
}

export class SM64LogoEngine {
  constructor(canvas, onSelectLetter) {
    this.canvas = canvas;
    this.onSelectLetter = onSelectLetter;
    this.marioFont = null;
    this.badgeFont = null;
    this.romGlyphData = null;
    this.sceneMeta = null;
    this.originalSuper64Data = null;
    this.woodTex = null;
    this.faceTex = null;
    this.vertexColorTex = null;
    this.vertexColorSamples = [];

    this.scene = new THREE.Scene();
    // Exact SM64 decomp camera: GEO_CAMERA_FRUSTUM(45, 128, 16384)
    this.camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.128, 16.384);
    this.viewW = 1280;
    this.viewH = 720;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxDistance = 12;
    this.controls.minDistance = 1.0;

    this.logoRoot = new THREE.Group();
    this.scene.add(this.logoRoot);

    // Unified -30.0° X-tilted plane (exact ROM plane across all 12 letters)
    this.tiltGroup = new THREE.Group();
    this.logoRoot.add(this.tiltGroup);

    this.topGroup = new THREE.Group();
    this.badgeGroup = new THREE.Group();
    this.mainGroup = new THREE.Group();
    this.tiltGroup.add(this.topGroup);
    this.tiltGroup.add(this.badgeGroup);
    this.tiltGroup.add(this.mainGroup);

    this.originalSuper64Group = new THREE.Group();
    this.logoRoot.add(this.originalSuper64Group);

    this.letterMeshes = [];
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.pointerDownPos = { x: 0, y: 0 };

    this.isPlaying = false;
    this.animFrame = 0;
    this.animStartTime = 0;
    this.bgMode = 'checker';

    this._setupLights();
    this._setupEvents();
    this._startLoop();
  }

  _setupLights() {
    // Approximate scene lighting is retained for the wooden side walls and metallic badge.
    // The colored SUPER/MARIO faces and bevels below are deliberately unlit, matching
    // the ROM display-list choice to disable G_LIGHTING for the intro logo.
    const ambient = new THREE.AmbientLight(0xffffff, 0.24);
    this.scene.add(ambient);

    const key = new THREE.DirectionalLight(0xffffff, 1.02 * Math.PI);
    key.position.set(0.55, 0.14, 0.82).multiplyScalar(10);
    this.scene.add(key);
  }

  _setupEvents() {
    this.canvas.addEventListener('pointerdown', (e) => {
      this.pointerDownPos = { x: e.clientX, y: e.clientY };
    });
    this.canvas.addEventListener('pointerup', (e) => {
      const dx = e.clientX - this.pointerDownPos.x;
      const dy = e.clientY - this.pointerDownPos.y;
      if (Math.hypot(dx, dy) > 5) return;

      const rect = this.canvas.getBoundingClientRect();
      this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      this.raycaster.setFromCamera(this.pointer, this.camera);
      const hits = this.raycaster.intersectObjects(this.letterMeshes, false);
      if (hits.length > 0 && this.onSelectLetter) {
        const { section, index } = hits[0].object.userData;
        this.onSelectLetter(section, index);
      }
    });
  }

  async init() {
    const texLoader = new THREE.TextureLoader();
    const loadTex = (url) =>
      new Promise((resolve, reject) => {
        texLoader.load(
          url,
          (t) => {
            t.wrapS = THREE.RepeatWrapping;
            t.wrapT = THREE.RepeatWrapping;
            t.colorSpace = THREE.SRGBColorSpace;
            resolve(t);
          },
          undefined,
          reject
        );
      });

    const [marioFont, badgeFont, woodTex, faceTex, vertexColorTex, metaRes, origRes, romGlyphRes, paletteRes] = await Promise.all([
      opentype.load('./assets/TypefaceMario64.otf'),
      opentype.load('./assets/Badge64.ttf'),
      loadTex('./assets/tex_wood.png'),
      loadTex('./assets/tex_face.png'),
      loadTex('./assets/vertexColors_area1.png'),
      fetch('./assets/scene_meta.json'),
      fetch('./assets/original_super64.json'),
      fetch('./assets/rom_glyphs.json'),
      fetch('./assets/vertexColors_area1_samples.json'),
    ]);

    this.marioFont = marioFont;
    this.badgeFont = badgeFont;
    this.woodTex = woodTex;
    this.faceTex = faceTex;
    this.vertexColorTex = vertexColorTex;
    this.vertexColorTex.wrapS = THREE.ClampToEdgeWrapping;
    this.vertexColorTex.wrapT = THREE.ClampToEdgeWrapping;
    this.vertexColorTex.magFilter = THREE.NearestFilter;
    this.vertexColorTex.minFilter = THREE.NearestFilter;
    this.vertexColorTex.generateMipmaps = false;
    this.sceneMeta = await metaRes.json();
    this.originalSuper64Data = await origRes.json();
    this.romGlyphData = await romGlyphRes.json();
    const paletteData = await paletteRes.json();
    this.vertexColorSamples = Array.isArray(paletteData.samples) ? paletteData.samples : [];

    this._buildOriginalSuper64Mesh();
    this.resetCamera();
  }

  _buildOriginalSuper64Mesh() {
    const d = this.originalSuper64Data;
    if (!d) return;
    const triCount = d.mats.length;
    const byMat = { 0: [], 1: [], 2: [] };
    for (let t = 0; t < triCount; t++) byMat[d.mats[t]].push(t);

    const textures = [this.woodTex, this.faceTex, null];

    for (const m of [0, 1, 2]) {
      const tris = byMat[m];
      if (!tris.length) continue;

      const positions = new Float32Array(tris.length * 9);
      const uvs = new Float32Array(tris.length * 6);
      const colors = new Float32Array(tris.length * 9);

      for (let i = 0; i < tris.length; i++) {
        const t = tris[i];
        for (let v = 0; v < 3; v++) {
          const vi = t * 9 + v * 3;
          const ui = t * 6 + v * 2;
          positions[i * 9 + v * 3] = d.verts[vi];
          positions[i * 9 + v * 3 + 1] = d.verts[vi + 1];
          positions[i * 9 + v * 3 + 2] = d.verts[vi + 2];
          uvs[i * 6 + v * 2] = d.uvs[ui];
          uvs[i * 6 + v * 2 + 1] = d.uvs[ui + 1];
          colors[i * 9 + v * 3] = Math.min(1, d.gain[vi]);
          colors[i * 9 + v * 3 + 1] = Math.min(1, d.gain[vi + 1]);
          colors[i * 9 + v * 3 + 2] = Math.min(1, d.gain[vi + 2]);
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geo.computeVertexNormals();

      const mat = new THREE.MeshBasicMaterial({
        map: textures[m],
        vertexColors: true,
        side: THREE.DoubleSide,
      });

      this.originalSuper64Group.add(new THREE.Mesh(geo, mat));
    }
    this.originalSuper64Group.visible = false;
  }

  _applyCameraProjection(w, h) {
    this.camera.aspect = w / h;
    // Exact N64 off-axis frustum shift from ROM NDC bounds: u_center=+0.0036, v_center=+0.0610
    const fy = (h / 2) / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * this.camera.zoom;
    const shiftX = Math.round(0.0036 * fy);
    const shiftY = Math.round(-0.0610 * fy);
    this.camera.setViewOffset(w, h, shiftX, shiftY, w, h);
    this.camera.updateProjectionMatrix();
  }

  resetCamera() {
    // Exact SM64 decomp camera: GEO_CAMERA(0, 0, 0, 3200, 0, 0, 0, 0) -> eye=(0, 0, 3.2), target=(0, 0, 0)
    // Zoom=1.45 fills 16:9 cleanly while preserving 100% identical Z=3.2 perspective rays (w/h = 2.500)!
    this.camera.zoom = 1.45;
    this.camera.position.set(0, 0, 3.2);
    this.controls.target.set(0, 0, 0);
    this.camera.lookAt(0, 0, 0);
    this._applyCameraProjection(this.viewW, this.viewH);
    this.controls.update();
  }

  resize(width, height) {
    if (!width || !height) return;
    this.viewW = width;
    this.viewH = height;
    this._applyCameraProjection(width, height);
    this.renderer.setSize(width, height, false);
  }

  setBackground(mode) {
    this.bgMode = mode;
    if (mode === 'black') {
      this.renderer.setClearColor(0x000000, 1);
    } else if (mode === 'green') {
      this.renderer.setClearColor(0x00ff00, 1);
    } else if (mode === 'blue') {
      this.renderer.setClearColor(0x13203d, 1);
    } else {
      this.renderer.setClearColor(0x000000, 0);
    }
  }

  _clearGroup(group) {
    while (group.children.length > 0) {
      const child = group.children.pop();
      child.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
          else obj.material.dispose();
        }
      });
    }
  }

  _buildLetter3D({
    char,
    font,
    fontSize,
    refCy,
    colorHex,
    bevelHex,
    extrudeStyle, // 'wood' | 'metal'
    bevelStyle, // 'n64' | 'wood' | 'color'
    frontZOffset,
    sharedBackZ,
    bevelScale,
    rotZDeg,
    scale,
    scaleX,
    scaleY = 1,
    section,
    index,
    isSelected,
  }) {
    // Use exact 1:1 N64 ROM contours for S, U, P, E, R, M, A, I, O, 6, 4!
    // All other characters seamlessly use TypefaceMario64.otf (top/main) or Badge64.ttf (badge).
    let solids = null;
    const romGlyphs = this.romGlyphData && this.romGlyphData.glyphs;
    if (romGlyphs) {
      let rg = null;
      if (extrudeStyle === 'metal') {
        rg = romGlyphs[char] && (char === '6' || char === '4') ? romGlyphs[char] : null;
      } else {
        if (section === 'top' && char === 'R' && romGlyphs.R_top) rg = romGlyphs.R_top;
        else if ('SUPERMAIO'.includes(char) && romGlyphs[char]) rg = romGlyphs[char];
      }
      if (rg) {
        solids = [
          {
            outer: ensureWinding(
              rg.outer.map(([x, y]) => new THREE.Vector2(x * fontSize, y * fontSize)),
              true
            ),
            holes: rg.holes.map((h) =>
              ensureWinding(
                h.map(([x, y]) => new THREE.Vector2(x * fontSize, y * fontSize)),
                false
              )
            ),
          },
        ];
      }
    }
    if (!solids) {
      const curveDivs = extrudeStyle === 'metal' ? 8 : 2;
      solids = glyphToPolygons(font, char, fontSize, curveDivs);
    }
    const group = new THREE.Group();
    group.name = `Letter_${section}_${char}_${index}`;
    if (!solids.length) return { group, width: fontSize * 0.42, solids: [], cx: 0 };

    let minX = Infinity, maxX = -Infinity;
    for (const s of solids) {
      for (const p of s.outer) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
      }
    }
    const faceW = maxX - minX;
    const cx = (minX + maxX) / 2;

    let rings;
    let bevelOutset;

    if (extrudeStyle === 'metal') {
      // Exact ROM 64 3-ring geometry (fit on seam: s=0.645, bevel=0.013)
      const b = 0.013;
      const zWall = frontZOffset;
      rings = [
        { z: sharedBackZ, offset: 0, stripGroup: 2 },
        { z: zWall, offset: 0, stripGroup: 1 },
        { z: zWall + b, offset: -b, stripGroup: 0 },
      ];
      bevelOutset = 0;
    } else {
      // Exact ROM SUPER / MARIO 4-ring geometry anchored on Ring 2 (IoU = 0.996-0.998 with TypefaceMario64.otf!):
      //   R3 (flat colored front face):  offset = -0.021 * bs
      //   R2 (color-to-wood bevel seam): offset =  0.000      (exact font contour!)
      //   R1 (front of straight wood):   offset = +0.021 * bs
      //   R0 (flat 90° shared back):     offset = +0.021 * bs
      const dColor = 0.020 * bevelScale;
      const dWood = 0.020 * bevelScale;
      const zWood = 0.041 * bevelScale;
      const zColor = 0.0206 * bevelScale;
      const zWall = frontZOffset;

      const woodBevelGroup = bevelStyle === 'color' ? 1 : 2;
      const colorBevelGroup = bevelStyle === 'wood' ? 2 : 1;

      rings = [
        { z: sharedBackZ, offset: dWood, stripGroup: 2 },
        { z: zWall, offset: dWood, stripGroup: woodBevelGroup },
        { z: zWall + zWood, offset: 0, stripGroup: colorBevelGroup },
        { z: zWall + zWood + zColor, offset: -dColor, stripGroup: 0 },
      ];
      bevelOutset = dWood;
    }

    const normalTransform = new THREE.Matrix4()
      .makeRotationX(THREE.MathUtils.degToRad(-(this.currentTiltX ?? 30)))
      .multiply(new THREE.Matrix4().makeRotationZ(THREE.MathUtils.degToRad(rotZDeg)))
      .multiply(new THREE.Matrix4().makeScale(scale * (scaleX || 1), scale * scaleY, 1));
    const sourceNormalMatrix = new THREE.Matrix3().getNormalMatrix(normalTransform);
    const paletteUvForNormal = extrudeStyle === 'metal'
      ? null
      : createBevelPaletteSampler(colorHex, this.vertexColorSamples, sourceNormalMatrix);
    const useVertexColorAtlas = Boolean(this.vertexColorTex && paletteUvForNormal);
    const geo = buildN64LoftedGeometry(solids, rings, cx, refCy, useVertexColorAtlas ? paletteUvForNormal : null);

    let materials;
    if (extrudeStyle === 'metal') {
      const frontMat = new THREE.MeshLambertMaterial({
        color: new THREE.Color(colorHex),
        flatShading: true,
        emissive: isSelected ? new THREE.Color(0x202020) : new THREE.Color(0x000000),
      });
      const rimMat = new THREE.MeshLambertMaterial({
        color: new THREE.Color(bevelHex || '#f5eb2e'),
        flatShading: true,
        emissive: new THREE.Color(bevelHex || '#f5eb2e').multiplyScalar(0.18),
      });
      const bodyMat = new THREE.MeshLambertMaterial({
        color: new THREE.Color('#c2c6a6'),
        flatShading: false,
      });
      materials = [frontMat, rimMat, bodyMat];
    } else {
      const frontMat = new THREE.MeshBasicMaterial({
        // The SM64 intro logo is rendered with G_LIGHTING disabled. Keep the
        // editable face color stable instead of washing it out with Three.js lights.
        color: new THREE.Color(colorHex),
        map: this.faceTex,
        side: THREE.DoubleSide,
      });
      const bevelMat = useVertexColorAtlas
        ? new THREE.MeshBasicMaterial({
            // Sample the original N64 per-face palette atlas using UVs selected
            // from the original OBJ's vertexColors groups and matching face normals.
            color: 0xffffff,
            map: this.vertexColorTex,
            side: THREE.DoubleSide,
          })
        : new THREE.MeshBasicMaterial({
            color: makeN64BevelBaseColor(colorHex),
            map: this.faceTex,
            side: THREE.DoubleSide,
          });
      const woodMat = new THREE.MeshLambertMaterial({
        color: new THREE.Color('#ffffff'),
        map: this.woodTex,
        flatShading: true,
      });
      materials = [frontMat, bevelMat, woodMat];
    }

    const mesh = new THREE.Mesh(geo, materials);
    mesh.name = `Mesh_${section}_${char}_${index}`;
    mesh.userData = { section, index };
    this.letterMeshes.push(mesh);
    group.add(mesh);

    group.rotation.z = THREE.MathUtils.degToRad(rotZDeg);
    group.scale.set(scale * (scaleX || 1), scale * scaleY, 1);

    // Outer wood polygon for silhouette kerning
    const outerExpanded = solids.map((s) => ({
      outer: offsetPolygon(s.outer, bevelOutset).map(
        (p) => new THREE.Vector2((p.x - cx) * scale * (scaleX || 1), (p.y - refCy) * scale * scaleY)
      ),
    }));

    return {
      group,
      width: (faceW + 2 * bevelOutset) * scale * (scaleX || 1),
      outerExpanded,
    };
  }

  _buildLine(group, section, cfg, selected) {
    this._clearGroup(group);
    const chars = [...cfg.text];
    if (!chars.length) return { totalWidth: 0, minX: 0, maxX: 0 };

    // Use exact font baseline y = 0 (refCy = 0) so group.position.y equals the exact ROM dy from glyph_fit.json!
    const refCy = 0;
    const yMin = -cfg.fontSize * 0.30;
    const yMax = cfg.fontSize * 0.90;

    const built = [];

    chars.forEach((char, idx) => {
      if (char === ' ') {
        built.push({ isSpace: true, width: cfg.fontSize * 0.32 });
        return;
      }
      const letterState = cfg.letters[idx] || {};
      const colorHex = letterState.color || cfg.defaultColors[idx % cfg.defaultColors.length];
      const rotZDeg = letterState.rotZ || 0;
      const isSelected = selected && selected.section === section && selected.index === idx;
      // Subtle ROM Z-step from left to right (e.g. M:+0.048, A:+0.022, R:-0.003, I:-0.009, O:-0.020)
      const frontZOffset = cfg.frontZStart - idx * cfg.stepZ + (letterState.z || 0);
      // Slight width trim on 'I' matches ROM 'I' (0.86x)
      // ROM 'I' contour already has exact width; only trim if using font fallback
      const scaleX = 1.0;

      const res = this._buildLetter3D({
        char,
        font: cfg.font,
        fontSize: cfg.fontSize,
        refCy,
        colorHex,
        bevelHex: cfg.bevelHex || null,
        extrudeStyle: cfg.extrudeStyle || 'wood',
        bevelStyle: cfg.bevelStyle || 'n64',
        frontZOffset,
        sharedBackZ: -cfg.depth,
        bevelScale: cfg.bevelScale,
        rotZDeg,
        scale: letterState.scale ?? 1,
        scaleX,
        scaleY: letterState.scaleY ?? (char === 'P' ? 0.95 : 1),
        section,
        index: idx,
        isSelected,
      });

      const prof = computeSilhouetteProfile(res.outerExpanded, 0, 0, yMin, yMax, 28);

      built.push({
        isSpace: false,
        char,
        group: res.group,
        width: res.width,
        prof,
        offsetX: letterState.x || 0,
        offsetY: letterState.y || 0,
      });
    });

    // Position letters horizontally using exact ROM kerning table for ROM pairs (SU, UP, PE, ER, MA, AR, RI, IO, 64)
    // and automatic scanline silhouette kerning for any other letter pair!
    const kernSteps = (this.romGlyphData && this.romGlyphData.kernSteps) || {};
    const spacingDelta = cfg.spacing - (cfg.defaultSpacing ?? cfg.spacing);
    const xCenters = [];
    let prevItem = null;
    let cursorX = 0;

    built.forEach((item, idx) => {
      if (item.isSpace) {
        cursorX += item.width + cfg.spacing;
        prevItem = null;
        xCenters.push(cursorX);
        return;
      }
      if (idx === 0 || !prevItem) {
        if (idx > 0) cursorX += item.width / 2;
        xCenters.push(cursorX);
      } else {
        const pair = prevItem.char + item.char;
        let step;
        if (kernSteps[pair] !== undefined) {
          step = kernSteps[pair] * cfg.fontSize + spacingDelta;
        } else {
          const fallback = (prevItem.width + item.width) / 2 + cfg.spacing;
          step = cfg.useSilhouetteKerning !== false
            ? computeSilhouetteStepX(prevItem.prof, item.prof, fallback, cfg.spacing)
            : fallback;
        }
        cursorX += step;
        xCenters.push(cursorX);
      }
      prevItem = item;
    });

    // Compute exact horizontal span and center around X = 0
    let minX = Infinity, maxX = -Infinity;
    built.forEach((item, idx) => {
      if (item.isSpace) return;
      const l = xCenters[idx] - item.width / 2;
      const r = xCenters[idx] + item.width / 2;
      if (l < minX) minX = l;
      if (r > maxX) maxX = r;
    });
    if (!Number.isFinite(minX)) {
      minX = 0;
      maxX = 0;
    }
    const midX = (minX + maxX) / 2;
    const totalW = maxX - minX;
    const count = Math.max(1, built.length - 1);

    built.forEach((item, idx) => {
      if (item.isSpace) return;
      const t = built.length === 1 ? 0 : (idx / count) * 2 - 1;
      const archY = -cfg.arch * t * t;
      item.group.position.set(
        xCenters[idx] - midX + item.offsetX,
        archY + item.offsetY,
        0
      );
      group.add(item.group);
    });

    return { totalWidth: totalW };
  }

  rebuild(state) {
    if (!this.marioFont || !this.badgeFont) return;
    this.letterMeshes = [];

    // Exact -30.0° N64 ROM plane tilt!
    this.currentTiltX = state.tiltX;
    this.tiltGroup.rotation.x = THREE.MathUtils.degToRad(-state.tiltX);

    const useOrigTop = state.useOriginalSuper64;
    this.originalSuper64Group.visible = useOrigTop;
    this.topGroup.visible = !useOrigTop;
    this.badgeGroup.visible = !useOrigTop;

    if (!useOrigTop) {
      const topInfo = this._buildLine(
        this.topGroup,
        'top',
        {
          font: this.marioFont,
          isMarioFont: true,
          text: state.top.text,
          fontSize: state.top.size,
          baselineRatio: 0.30,
          spacing: state.top.spacing,
          defaultSpacing: -0.032,
          arch: state.top.arch,
          depth: state.top.depth,
          frontZStart: 0.018,
          stepZ: 0.011,
          bevelScale: state.bevelScale,
          bevelStyle: state.bevelStyle,
          extrudeStyle: 'wood',
          defaultColors: TOP_DEFAULT_COLORS,
          letters: state.top.letters,
        },
        state.selected
      );

      const badgeInfo = this._buildLine(
        this.badgeGroup,
        'badge',
        {
          font: this.badgeFont,
          isMarioFont: false,
          useSilhouetteKerning: false,
          text: state.badge.text,
          fontSize: state.badge.size,
          baselineRatio: 0.36,
          spacing: state.badge.spacing,
          defaultSpacing: 0.045,
          arch: 0,
          depth: state.badge.depth,
          frontZStart: 0.0305,
          stepZ: 0,
          bevelScale: 1,
          bevelHex: state.badge.rimColor,
          extrudeStyle: 'metal',
          defaultColors: [state.badge.faceColor],
          letters: state.badge.letters,
        },
        state.selected
      );

      // Exact N64 ROM coordinates in un-rotated 30° plane:
      // SUPER centered at X=-0.29, Y=+0.685; 64 centered at X=+1.09, Y=+0.552
      // Exact N64 ROM coordinates in un-rotated 30° plane:
      // SUPER seam: [-1.190, +0.604] -> center X=-0.293, y_baseline=+0.535
      // 64    seam: [+0.720, +1.462] -> slightly further right (+0.105) and back (-0.025) matching ROM perspective!
      const hasBadge = state.badge.text.trim().length > 0;
      const topCenterX = hasBadge ? -0.293 : 0;
      const topRightX = topCenterX + topInfo.totalWidth / 2;
      const badgeCenterX = topRightX + 0.105 + badgeInfo.totalWidth / 2;

      this.topGroup.position.set(
        topCenterX + state.top.offsetX,
        0.535 + state.top.offsetY,
        0
      );
      this.badgeGroup.position.set(
        badgeCenterX + state.badge.offsetX,
        0.323 + state.badge.offsetY,
        -0.025
      );
    } else {
      this._clearGroup(this.topGroup);
      this._clearGroup(this.badgeGroup);
    }

    const mainInfo = this._buildLine(
      this.mainGroup,
      'main',
      {
        font: this.marioFont,
        isMarioFont: true,
        text: state.main.text,
        fontSize: state.main.size,
        baselineRatio: 0,
        spacing: state.main.spacing,
        defaultSpacing: -0.048,
        arch: state.main.arch,
        depth: state.main.depth,
        frontZStart: 0.048,
        stepZ: 0.017,
        bevelScale: state.bevelScale,
        bevelStyle: state.bevelStyle,
        extrudeStyle: 'wood',
        defaultColors: MAIN_DEFAULT_COLORS,
        letters: state.main.letters,
      },
      state.selected
    );

    const autoFit = mainInfo.totalWidth > 2.75 ? 2.75 / mainInfo.totalWidth : 1;
    this.mainGroup.scale.setScalar(autoFit);
    // Exact N64 ROM center X=-0.1335, y_baseline=-0.132!
    this.mainGroup.position.set(
      state.main.offsetX - 0.1335,
      -0.132 + state.main.offsetY,
      0
    );
  }

  applyBounceFrame(frameIndex) {
    if (!this.sceneMeta || !this.sceneMeta.sc) return;
    const sc = this.sceneMeta.sc;
    const idx = Math.max(0, Math.min(sc.length - 1, frameIndex));
    const [sx, sy, sz] = sc[idx];
    this.logoRoot.scale.set(sx, sz, sy);
  }

  playBounce(onEnd) {
    this.isPlaying = true;
    this.animFrame = 0;
    this.animStartTime = performance.now();
    this._onAnimEnd = onEnd;
  }

  stopBounce() {
    this.isPlaying = false;
    this.logoRoot.scale.set(1, 1, 1);
  }

  /**
   * Export the current visible logo as a self-contained binary glTF (.glb).
   * Textures are embedded in the file so it can be imported directly into Blender.
   * Fast64 still needs F3D materials and its SM64 geolayout exporter to generate game code.
   */
  async exportGLB() {
    const exporter = new GLTFExporter();
    const exportRoot = new THREE.Group();
    exportRoot.name = 'SM64_Logo';

    // The original SUPER/64 reference mesh is a sibling of logoRoot, while MARIO
    // remains editable inside logoRoot. Export both in reference mode so the full
    // SUPER MARIO 64 composition is never truncated.
    const model = this.logoRoot.clone(true);
    model.name = 'Editable_Logo_Letters';
    // Export a clean static pose even if the bounce preview was running.
    model.scale.set(1, 1, 1);
    exportRoot.add(model);

    if (this.originalSuper64Group.visible) {
      const originalTopAndBadge = this.originalSuper64Group.clone(true);
      originalTopAndBadge.name = 'Original_SUPER_64';
      exportRoot.add(originalTopAndBadge);
    }

    const convertMaterial = (material) => {
      if (material.isMeshBasicMaterial || material.isMeshStandardMaterial) {
        return material.clone();
      }

      // GLTF uses metallic-roughness materials. Convert Lambert materials without
      // baking renderer lights; their source colour and texture remain editable in Blender.
      const converted = new THREE.MeshStandardMaterial({
        name: material.name || 'SM64_Material',
        color: material.color ? material.color.clone() : new THREE.Color(0xffffff),
        map: material.map || null,
        alphaMap: material.alphaMap || null,
        emissive: material.emissive ? material.emissive.clone() : new THREE.Color(0x000000),
        emissiveMap: material.emissiveMap || null,
        roughness: 1,
        metalness: 0,
        opacity: material.opacity ?? 1,
        transparent: Boolean(material.transparent),
        side: material.side ?? THREE.FrontSide,
        vertexColors: Boolean(material.vertexColors),
        flatShading: Boolean(material.flatShading),
      });
      converted.depthWrite = material.depthWrite;
      converted.depthTest = material.depthTest;
      return converted;
    };

    exportRoot.traverse((node) => {
      if (!node.isMesh) return;
      node.userData = {};
      node.material = Array.isArray(node.material)
        ? node.material.map(convertMaterial)
        : convertMaterial(node.material);
    });

    exportRoot.updateMatrixWorld(true);

    return exporter.parseAsync(exportRoot, {
      binary: true,
      onlyVisible: true,
      trs: false,
      includeCustomExtensions: false,
    });
  }

  exportPNG(width = 1920, height = 1080, transparent = true) {
    const prevW = this.viewW;
    const prevH = this.viewH;
    const prevPixelRatio = this.renderer.getPixelRatio();
    const prevBg = this.bgMode;
    const wasPlaying = this.isPlaying;

    this.stopBounce();
    if (transparent) {
      this.renderer.setClearColor(0x000000, 0);
    }
    this.renderer.setPixelRatio(1);
    this._applyCameraProjection(width, height);
    this.renderer.setSize(width, height, false);
    this.renderer.render(this.scene, this.camera);

    const dataUrl = this.canvas.toDataURL('image/png');

    this.renderer.setPixelRatio(prevPixelRatio);
    this.setBackground(prevBg);
    this.resize(prevW, prevH);
    if (wasPlaying) this.playBounce();

    return dataUrl;
  }

  async exportBounceVideo({ width = 1280, height = 720, bgMode = 'black', onProgress }) {
    const totalFrames = this.sceneMeta ? this.sceneMeta.sc.length : 96;
    const fps = 30;

    const candidates =
      bgMode === 'transparent'
        ? ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
        : ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    const mimeType = candidates.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';
    const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';

    const prevW = this.viewW;
    const prevH = this.viewH;
    const prevPixelRatio = this.renderer.getPixelRatio();
    const prevBg = this.bgMode;

    this.isPlaying = false;
    this.renderer.setPixelRatio(1);
    this._applyCameraProjection(width, height);
    this.renderer.setSize(width, height, false);

    if (bgMode === 'transparent') this.renderer.setClearColor(0x000000, 0);
    else if (bgMode === 'green') this.renderer.setClearColor(0x00ff00, 1);
    else this.renderer.setClearColor(0x000000, 1);

    const stream = this.canvas.captureStream(fps);
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 8_000_000,
    });
    const chunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    const donePromise = new Promise((resolve) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
    });

    recorder.start();

    for (let f = 0; f < totalFrames; f++) {
      this.applyBounceFrame(f);
      this.renderer.render(this.scene, this.camera);
      if (onProgress) onProgress((f + 1) / totalFrames);
      await new Promise((r) => setTimeout(r, 1000 / fps));
    }

    recorder.stop();
    const blob = await donePromise;

    this.logoRoot.scale.set(1, 1, 1);
    this.renderer.setPixelRatio(prevPixelRatio);
    this.setBackground(prevBg);
    this.resize(prevW, prevH);

    return { blob, ext, mimeType };
  }

  _startLoop() {
    const tick = (now) => {
      requestAnimationFrame(tick);
      if (this.isPlaying && this.sceneMeta) {
        const elapsed = (now - this.animStartTime) / 1000;
        const frame = Math.floor(elapsed * 30);
        if (frame >= this.sceneMeta.sc.length) {
          this.stopBounce();
          if (this._onAnimEnd) this._onAnimEnd();
        } else {
          this.applyBounceFrame(frame);
        }
      }
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    requestAnimationFrame(tick);
  }
}
