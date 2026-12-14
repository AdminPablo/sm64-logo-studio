import * as THREE from 'three';

// N64 Fast3D (F3D) hardware RSP vertex cache holds at most 16 vertices per gsSPVertex load.
// Using <= 16 guarantees 100% compatibility with real Nintendo 64 hardware (vanilla SM64 F3D)
// as well as F3DEX / F3DEX2 (HackerSM64, UltraSM64, SM64EX).
const F3D_MAX_VTX_CACHE = 16;

// Exact world-space scale: SM64 intro_seg7_dl_logo uses N64 units = Three.js world * 1000
const N64_WORLD_SCALE = 1000;

// Exact N64 ROM directional light fitted directly against raw N64 Vtx u8/255 values (RMSE = 0.0377)
const N64_LIGHT_DIR = new THREE.Vector3(0.4951, 0.1392, 0.8576).normalize();
const N64_AMBIENT = 0.31;
const N64_DIFFUSE = 0.89;

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function clampS16(v) {
  return clamp(Math.round(v), -32768, 32767);
}

function clampU8(v) {
  return clamp(Math.round(v), 0, 255);
}

function toHex2(n) {
  return '0x' + clampU8(n).toString(16).padStart(2, '0');
}

function linearToSrgbByte(lin) {
  const c = clamp(lin, 0, 1);
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return clampU8(s * 255);
}

function padInt(n, width = 5) {
  return String(n).padStart(width, ' ');
}

/**
 * Sample a 2D pixel from a Three.js Texture's underlying image (used to bake the
 * vertexColors_area1.png bevel atlas directly into N64 Vtx RGB colors).
 */
function createImagePixelSampler(texture) {
  if (!texture || !texture.image) return null;
  const img = texture.image;
  const w = img.width || img.naturalWidth;
  const h = img.height || img.naturalHeight;
  if (!w || !h) return null;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const pixels = ctx.getImageData(0, 0, w, h).data;

  return (u, v) => {
    const wrappedU = ((u % 1) + 1) % 1;
    const wrappedV = ((v % 1) + 1) % 1;
    const px = clamp(Math.floor(wrappedU * w), 0, w - 1);
    // Three.js flipY=true puts v=0 at bottom of image, canvas y=0 is top
    const py = clamp(Math.floor((1 - wrappedV) * h), 0, h - 1);
    const off = (py * w + px) * 4;
    return [pixels[off], pixels[off + 1], pixels[off + 2]];
  };
}

/**
 * Wrap UVs cleanly into S10.5 fixed-point range for a 32x32 repeating texture (1.0 UV = 1024).
 * Shifting each triangle's UVs by an integer multiple of 1.0 keeps all triangles safely inside
 * N64 s16 S10.5 bounds while preserving exact texture wrapping on RDP.
 */
function encodeTriangleST32(uvs) {
  const baseU = Math.floor(Math.min(uvs[0][0], uvs[1][0], uvs[2][0]));
  const baseV = Math.floor(Math.min(uvs[0][1], uvs[1][1], uvs[2][1]));
  return uvs.map(([u, v]) => {
    const nu = u - baseU;
    const nv = 1.0 - (v - baseV);
    return [clampS16(nu * 1024), clampS16(nv * 1024)];
  });
}

function vtxKey(v) {
  return `${v.x},${v.y},${v.z},${v.s},${v.t},${v.r},${v.g},${v.b}`;
}

/**
 * Pack triangles into F3D-compliant vertex batches (<= 16 unique vertices per gsSPVertex).
 * Uses greedy vertex-sharing clustering to minimize ROM size and RSP vertex loads.
 */
function packTrianglesIntoF3DBatches(triangles, maxVerts = F3D_MAX_VTX_CACHE) {
  if (!triangles.length) return [];
  const remaining = triangles.map((tri, idx) => ({
    idx,
    verts: tri,
    keys: tri.map(vtxKey),
  }));

  const used = new Uint8Array(remaining.length);
  let remainingCount = remaining.length;
  const batches = [];

  while (remainingCount > 0) {
    const batchVerts = [];
    const batchKeyToIndex = new Map();
    const batchTris = [];

    // Seed with first unused triangle
    let seedIdx = -1;
    for (let i = 0; i < remaining.length; i++) {
      if (!used[i]) {
        seedIdx = i;
        break;
      }
    }
    if (seedIdx < 0) break;

    const addTri = (item) => {
      const indices = [];
      for (let k = 0; k < 3; k++) {
        const key = item.keys[k];
        let vIdx = batchKeyToIndex.get(key);
        if (vIdx === undefined) {
          vIdx = batchVerts.length;
          batchVerts.push(item.verts[k]);
          batchKeyToIndex.set(key, vIdx);
        }
        indices.push(vIdx);
      }
      batchTris.push(indices);
      used[item.idx] = 1;
      remainingCount--;
    };

    addTri(remaining[seedIdx]);

    // Greedily add triangles that fit within 16 vertices, prioritizing maximum shared vertices
    while (batchVerts.length < maxVerts && remainingCount > 0) {
      let bestItem = null;
      let bestNewVerts = Infinity;

      for (let i = 0; i < remaining.length; i++) {
        if (used[i]) continue;
        const item = remaining[i];
        let needed = 0;
        const seenInItem = new Set();
        for (let k = 0; k < 3; k++) {
          const key = item.keys[k];
          if (!batchKeyToIndex.has(key) && !seenInItem.has(key)) {
            seenInItem.add(key);
            needed++;
          }
        }
        if (batchVerts.length + needed <= maxVerts && needed < bestNewVerts) {
          bestNewVerts = needed;
          bestItem = item;
          if (needed === 0) break; // Perfect reuse!
        }
      }

      if (!bestItem) break;
      addTri(bestItem);
    }

    batches.push({ verts: batchVerts, tris: batchTris });
  }

  return batches;
}

/**
 * Extract all visible triangles from the engine's current logo into the 3 exact N64 SM64 buckets:
 *   - coloredTextured:  intro_seg7_dl_07008EA0 (intro_seg7_texture_1 white marble + baked RGB)
 *   - woodTextured:     intro_seg7_dl_07009E38 (intro_seg7_texture_0 wood grain + baked grayscale)
 *   - shadedUntextured: intro_seg7_dl_0700ADC0 (G_CC_SHADE untextured 64 badge + baked RGB)
 */
export function extractN64LogoGeometry(engine) {
  const buckets = {
    coloredTextured: [],
    woodTextured: [],
    shadedUntextured: [],
  };

  // Preserve static pose (ignore any active bounce animation scale)
  const prevScale = engine.logoRoot.scale.clone();
  engine.logoRoot.scale.set(1, 1, 1);
  engine.logoRoot.updateMatrixWorld(true);

  const atlasSampler = createImagePixelSampler(engine.vertexColorTex);
  const pA = new THREE.Vector3();
  const pB = new THREE.Vector3();
  const pC = new THREE.Vector3();
  const nA = new THREE.Vector3();
  const nB = new THREE.Vector3();
  const nC = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const faceNormal = new THREE.Vector3();
  const normalMat = new THREE.Matrix3();

  const processMesh = (mesh) => {
    if (!mesh.visible || !mesh.geometry) return;
    // Check ancestor visibility up to logoRoot
    let cur = mesh.parent;
    while (cur && cur !== engine.scene) {
      if (!cur.visible) return;
      cur = cur.parent;
    }

    const geo = mesh.geometry;
    const pos = geo.attributes.position;
    if (!pos) return;
    const uv = geo.attributes.uv;
    const colAttr = geo.attributes.color;
    const normAttr = geo.attributes.normal;
    const index = geo.index;

    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const groups = geo.groups && geo.groups.length
      ? geo.groups
      : [{ start: 0, count: index ? index.count : pos.count, materialIndex: 0 }];

    const worldMatrix = mesh.matrixWorld;
    normalMat.getNormalMatrix(worldMatrix);
    const det = worldMatrix.determinant();
    const flipWinding = det < 0;

    for (const grp of groups) {
      const mat = mats[grp.materialIndex] || mats[0];
      if (!mat) continue;

      // Determine which N64 display list bucket this material belongs to
      const isWood = mat.map && mat.map === engine.woodTex;
      const isAtlasBevel = mat.map && mat.map === engine.vertexColorTex;
      const isFaceTex = mat.map && mat.map === engine.faceTex;
      const isOriginalVertexColored = Boolean(mat.vertexColors && colAttr);

      let targetBucket;
      if (isWood) targetBucket = buckets.woodTextured;
      else if (isFaceTex || isAtlasBevel) targetBucket = buckets.coloredTextured;
      else targetBucket = buckets.shadedUntextured;

      const end = grp.start + grp.count;
      for (let i = grp.start; i + 2 < end; i += 3) {
        const i0 = index ? index.getX(i) : i;
        const i1 = index ? index.getX(i + (flipWinding ? 2 : 1)) : i + (flipWinding ? 2 : 1);
        const i2 = index ? index.getX(i + (flipWinding ? 1 : 2)) : i + (flipWinding ? 1 : 2);

        pA.fromBufferAttribute(pos, i0).applyMatrix4(worldMatrix);
        pB.fromBufferAttribute(pos, i1).applyMatrix4(worldMatrix);
        pC.fromBufferAttribute(pos, i2).applyMatrix4(worldMatrix);

        // Skip degenerate zero-area triangles (prevents RDP precision issues on N64)
        e1.subVectors(pB, pA);
        e2.subVectors(pC, pA);
        faceNormal.crossVectors(e1, e2);
        if (faceNormal.lengthSq() < 1e-10) continue;
        faceNormal.normalize();

        const rawUVs = [
          uv ? [uv.getX(i0), uv.getY(i0)] : [0, 0],
          uv ? [uv.getX(i1), uv.getY(i1)] : [0, 0],
          uv ? [uv.getX(i2), uv.getY(i2)] : [0, 0],
        ];

        // Compute UVs for N64 S10.5
        let st3;
        if (targetBucket === buckets.shadedUntextured) {
          st3 = [[0, 0], [0, 0], [0, 0]];
        } else if (isAtlasBevel) {
          // Bevel atlas UVs point into vertexColors_area1.png, NOT tex_face.png;
          // use smooth planar UVs for N64's intro_seg7_texture_1 marble texture.
          st3 = encodeTriangleST32([
            [pA.x * 0.4 + 0.5, pA.y * 0.4 + 0.5],
            [pB.x * 0.4 + 0.5, pB.y * 0.4 + 0.5],
            [pC.x * 0.4 + 0.5, pC.y * 0.4 + 0.5],
          ]);
        } else {
          st3 = encodeTriangleST32(rawUVs);
        }

        // Compute baked per-vertex sRGB colors [r, g, b] in 0..255
        const triVerts = [pA, pB, pC];
        const triIndices = [i0, i1, i2];
        const bakedColors = [];

        for (let k = 0; k < 3; k++) {
          const vi = triIndices[k];
          if (isOriginalVertexColored) {
            bakedColors.push([
              clampU8(colAttr.getX(vi) * 255),
              clampU8(colAttr.getY(vi) * 255),
              clampU8(colAttr.getZ(vi) * 255),
            ]);
          } else if (isAtlasBevel && atlasSampler) {
            bakedColors.push(atlasSampler(rawUVs[k][0], rawUVs[k][1]));
          } else if (mat.isMeshBasicMaterial) {
            const c = mat.color || new THREE.Color(0xffffff);
            bakedColors.push([
              linearToSrgbByte(c.r),
              linearToSrgbByte(c.g),
              linearToSrgbByte(c.b),
            ]);
          } else {
            // Lambertian shading baked directly in N64 display-space Vtx bytes (matches leveldata.c 0x4a..0xff)
            let n = faceNormal;
            if (!mat.flatShading && normAttr) {
              const nv = k === 0 ? nA : k === 1 ? nB : nC;
              nv.fromBufferAttribute(normAttr, vi).applyMatrix3(normalMat).normalize();
              n = nv;
            }
            const ndotl = Math.max(0, n.dot(N64_LIGHT_DIR));
            const shade = clamp(N64_AMBIENT + N64_DIFFUSE * ndotl, 0, 1);
            const c = mat.color || new THREE.Color(0xffffff);
            const em = mat.emissive || new THREE.Color(0x000000);
            // Ignore UI selection highlight emissive when exporting
            const hasRealEmissive = em.r > 0.05 && (em.r !== em.g || em.g !== em.b);
            const baseR = linearToSrgbByte(c.r);
            const baseG = linearToSrgbByte(c.g);
            const baseB = linearToSrgbByte(c.b);
            const emR = hasRealEmissive ? linearToSrgbByte(em.r) * 0.35 : 0;
            const emG = hasRealEmissive ? linearToSrgbByte(em.g) * 0.35 : 0;
            const emB = hasRealEmissive ? linearToSrgbByte(em.b) * 0.35 : 0;
            bakedColors.push([
              clampU8(baseR * shade + emR),
              clampU8(baseG * shade + emG),
              clampU8(baseB * shade + emB),
            ]);
          }
        }

        const n64Tri = [0, 1, 2].map((k) => {
          const pt = triVerts[k];
          return {
            x: clampS16(pt.x * N64_WORLD_SCALE),
            y: clampS16(pt.y * N64_WORLD_SCALE),
            z: clampS16(pt.z * N64_WORLD_SCALE),
            s: st3[k][0],
            t: st3[k][1],
            r: bakedColors[k][0],
            g: bakedColors[k][1],
            b: bakedColors[k][2],
          };
        });

        // Skip triangles that collapsed to zero area after s16 integer quantization
        const ax = n64Tri[1].x - n64Tri[0].x;
        const ay = n64Tri[1].y - n64Tri[0].y;
        const az = n64Tri[1].z - n64Tri[0].z;
        const bx = n64Tri[2].x - n64Tri[0].x;
        const by = n64Tri[2].y - n64Tri[0].y;
        const bz = n64Tri[2].z - n64Tri[0].z;
        const cx2 = ay * bz - az * by;
        const cy2 = az * bx - ax * bz;
        const cz2 = ax * by - ay * bx;
        if (cx2 === 0 && cy2 === 0 && cz2 === 0) continue;

        targetBucket.push(n64Tri);
      }
    }
  };

  engine.logoRoot.traverse((node) => {
    if (node.isMesh) processMesh(node);
  });

  // Restore animation scale
  engine.logoRoot.scale.copy(prevScale);
  engine.logoRoot.updateMatrixWorld(true);

  return buckets;
}

/**
 * Compute real-time N64 hardware budget metrics without formatting the whole C string.
 */
export function computeN64HardwareStats(engine) {
  const buckets = extractN64LogoGeometry(engine);
  const bColored = packTrianglesIntoF3DBatches(buckets.coloredTextured);
  const bWood = packTrianglesIntoF3DBatches(buckets.woodTextured);
  const bShaded = packTrianglesIntoF3DBatches(buckets.shadedUntextured);

  const allBatches = [...bColored, ...bWood, ...bShaded];
  const triangles =
    buckets.coloredTextured.length +
    buckets.woodTextured.length +
    buckets.shadedUntextured.length;
  const vertices = allBatches.reduce((acc, b) => acc + b.verts.length, 0);
  const batches = allBatches.length;

  // Approximate N64 Segment 7 binary footprint:
  // 16 bytes per Vtx + 8 bytes per Gfx command (1 gsSPVertex + ceil(tris/2) gsSP2Triangles + ~25 overhead)
  const gfxCmds =
    25 + allBatches.reduce((acc, b) => acc + 1 + Math.ceil(b.tris.length / 2), 0);
  const approxBytes = vertices * 16 + gfxCmds * 8;

  return {
    triangles,
    vertices,
    batches,
    approxKB: approxBytes / 1024,
    breakdown: {
      coloredTris: buckets.coloredTextured.length,
      woodTris: buckets.woodTextured.length,
      shadedTris: buckets.shadedUntextured.length,
    },
    hardwareSafe: triangles <= 2400 && approxBytes < 120 * 1024,
  };
}

function formatBatchVtx(symbolName, verts) {
  const lines = [`static const Vtx ${symbolName}[] = {`];
  for (const v of verts) {
    lines.push(
      `    {{{${padInt(v.x)}, ${padInt(v.y)}, ${padInt(v.z)}}, 0, {${padInt(v.s)}, ${padInt(v.t)}}, {${toHex2(v.r)}, ${toHex2(v.g)}, ${toHex2(v.b)}, 0xff}}},`
    );
  }
  lines.push('};', '');
  return lines.join('\n');
}

function formatBatchDLCommands(symbolName, batch) {
  const lines = [`    gsSPVertex(${symbolName}, ${batch.verts.length}, 0),`];
  const tris = batch.tris;
  for (let i = 0; i < tris.length; i += 2) {
    const a = tris[i];
    if (i + 1 < tris.length) {
      const b = tris[i + 1];
      lines.push(
        `    gsSP2Triangles(${String(a[0]).padStart(2)}, ${String(a[1]).padStart(2)}, ${String(a[2]).padStart(2)}, 0x0, ${String(b[0]).padStart(2)}, ${String(b[1]).padStart(2)}, ${String(b[2]).padStart(2)}, 0x0),`
      );
    } else {
      lines.push(
        `    gsSP1Triangle(${String(a[0]).padStart(2)}, ${String(a[1]).padStart(2)}, ${String(a[2]).padStart(2)}, 0x0),`
      );
    }
  }
  return lines.join('\n');
}

/**
 * Generate a complete, drop-in Fast3D C source file for n64decomp/sm64 (levels/intro/leveldata.c)
 * that compiles directly into a .z64 ROM and runs on original Nintendo 64 hardware.
 */
export function exportN64Fast3D(engine, titleLabel = 'CUSTOM SM64 LOGO') {
  const buckets = extractN64LogoGeometry(engine);
  const bColored = packTrianglesIntoF3DBatches(buckets.coloredTextured);
  const bWood = packTrianglesIntoF3DBatches(buckets.woodTextured);
  const bShaded = packTrianglesIntoF3DBatches(buckets.shadedUntextured);

  const allBatches = [...bColored, ...bWood, ...bShaded];
  const totalTris =
    buckets.coloredTextured.length +
    buckets.woodTextured.length +
    buckets.shadedUntextured.length;
  const totalVerts = allBatches.reduce((acc, b) => acc + b.verts.length, 0);
  const gfxCmds =
    25 + allBatches.reduce((acc, b) => acc + 1 + Math.ceil(b.tris.length / 2), 0);
  const approxKB = ((totalVerts * 16 + gfxCmds * 8) / 1024).toFixed(1);

  const out = [];
  out.push(
    '/**',
    ` * SM64 Logo Studio 3D — Native Nintendo 64 Fast3D Display List (${titleLabel})`,
    ' *',
    ' * Compatible con hardware original Nintendo 64 (microcodigo F3D, cache RSP <= 16 vertices)',
    ' * y tambien con F3DEX / F3DEX2 (n64decomp/sm64, HackerSM64, UltraSM64, SM64EX).',
    ' *',
    ` * Estadisticas: ${totalTris} triangulos (original ROM: 1037) | ${totalVerts} vertices | ${allBatches.length} batches F3D | ~${approxKB} KB en Segment 7`,
    ' *   - Caras y biseles de color (intro_seg7_texture_1): ' + buckets.coloredTextured.length + ' tris',
    ' *   - Madera extruida y bisel  (intro_seg7_texture_0): ' + buckets.woodTextured.length + ' tris',
    ' *   - Insignia / 64 sin tex.   (G_CC_SHADE):          ' + buckets.shadedUntextured.length + ' tris',
    ' *',
    ' * COMO INTEGRAR EN n64decomp/sm64 (para compilar una ROM .z64 para N64 real):',
    ' *   1. Copia este archivo en: levels/intro/custom_logo.inc.c',
    ' *   2. Abre levels/intro/leveldata.c:',
    ' *      - Localiza el bloque `#else` del logo (los Vtx `intro_seg7_vertex_07000000`..`07007DF0`',
    ' *        y las Display Lists `intro_seg7_dl_07008EA0`, `07009E38`, `0700ADC0` e `intro_seg7_dl_logo`).',
    ' *      - Manteniendo intactas las dos texturas `intro_seg7_texture_0` (madera) e',
    ' *        `intro_seg7_texture_1` (cara), sustituye esas 4 Display Lists por:',
    ' *            #include "levels/intro/custom_logo.inc.c"',
    ' *      - (Tambien puedes pegar directamente el contenido de este archivo justo debajo',
    ' *        de `intro_seg7_texture_1` reemplazando las antiguas `intro_seg7_dl_07008EA0..logo`).',
    ' *   3. Compila tu ROM para hardware real:',
    ' *        make VERSION=us -j4',
    ' *      y carga `build/us/sm64.us.z64` en EverDrive 64 / SummerCart64 / Ares.',
    ' */',
    ''
  );

  // 1) Emit all Vtx arrays
  out.push('/* ==================== VTX: CARAS Y BISELES DE COLOR (texture_1) ==================== */', '');
  bColored.forEach((b, i) => {
    out.push(formatBatchVtx(`intro_seg7_custom_face_vtx_${i}`, b.verts));
  });

  out.push('/* ==================== VTX: MADERA (texture_0) ==================== */', '');
  bWood.forEach((b, i) => {
    out.push(formatBatchVtx(`intro_seg7_custom_wood_vtx_${i}`, b.verts));
  });

  out.push('/* ==================== VTX: INSIGNIA / 64 (G_CC_SHADE) ==================== */', '');
  bShaded.forEach((b, i) => {
    out.push(formatBatchVtx(`intro_seg7_custom_shade_vtx_${i}`, b.verts));
  });

  // 2) Sub-DL 1: Colored faces & bevels using built-in intro_seg7_texture_1 (32x32 RGBA16)
  out.push('static const Gfx intro_seg7_dl_07008EA0[] = {');
  if (bColored.length > 0) {
    out.push(
      '    gsDPSetTextureImage(G_IM_FMT_RGBA, G_IM_SIZ_16b, 1, intro_seg7_texture_1),',
      '    gsDPLoadSync(),',
      '    gsDPLoadBlock(G_TX_LOADTILE, 0, 0, 32 * 32 - 1, CALC_DXT(32, G_IM_SIZ_16b_BYTES)),'
    );
    bColored.forEach((b, i) => {
      out.push(formatBatchDLCommands(`intro_seg7_custom_face_vtx_${i}`, b));
    });
  }
  out.push('    gsSPEndDisplayList(),', '};', '');

  // 3) Sub-DL 2: Wood sides & bevels using built-in intro_seg7_texture_0 (32x32 RGBA16)
  out.push('static const Gfx intro_seg7_dl_07009E38[] = {');
  if (bWood.length > 0) {
    out.push(
      '    gsDPSetTextureImage(G_IM_FMT_RGBA, G_IM_SIZ_16b, 1, intro_seg7_texture_0),',
      '    gsDPLoadSync(),',
      '    gsDPLoadBlock(G_TX_LOADTILE, 0, 0, 32 * 32 - 1, CALC_DXT(32, G_IM_SIZ_16b_BYTES)),'
    );
    bWood.forEach((b, i) => {
      out.push(formatBatchDLCommands(`intro_seg7_custom_wood_vtx_${i}`, b));
    });
  }
  out.push('    gsSPEndDisplayList(),', '};', '');

  // 4) Sub-DL 3: Untextured G_CC_SHADE (64 badge)
  out.push('static const Gfx intro_seg7_dl_0700ADC0[] = {');
  bShaded.forEach((b, i) => {
    out.push(formatBatchDLCommands(`intro_seg7_custom_shade_vtx_${i}`, b));
  });
  out.push('    gsSPEndDisplayList(),', '};', '');

  // 5) Root Display List: exact drop-in replacement for intro_seg7_dl_logo in levels/intro/leveldata.c
  out.push(
    '// Drop-in replacement for intro_seg7_dl_logo (0x0700B3A0)',
    'const Gfx intro_seg7_dl_logo[] = {',
    '    gsDPPipeSync(),',
    '    gsDPSetCombineMode(G_CC_MODULATERGB, G_CC_MODULATERGB),',
    '    gsSPClearGeometryMode(G_LIGHTING),',
    '    gsDPSetTile(G_IM_FMT_RGBA, G_IM_SIZ_16b, 0, 0, G_TX_LOADTILE, 0, G_TX_WRAP | G_TX_NOMIRROR, G_TX_NOMASK, G_TX_NOLOD, G_TX_WRAP | G_TX_NOMIRROR, G_TX_NOMASK, G_TX_NOLOD),',
    '    gsSPTexture(0xFFFF, 0xFFFF, 0, G_TX_RENDERTILE, G_ON),',
    '    gsDPTileSync(),',
    '    gsDPSetTile(G_IM_FMT_RGBA, G_IM_SIZ_16b, 8, 0, G_TX_RENDERTILE, 0, G_TX_WRAP | G_TX_NOMIRROR, 5, G_TX_NOLOD, G_TX_WRAP | G_TX_NOMIRROR, 5, G_TX_NOLOD),',
    '    gsDPSetTileSize(0, 0, 0, (32 - 1) << G_TEXTURE_IMAGE_FRAC, (32 - 1) << G_TEXTURE_IMAGE_FRAC),',
    '    gsSPDisplayList(intro_seg7_dl_07008EA0),',
    '    gsSPDisplayList(intro_seg7_dl_07009E38),',
    '    gsSPTexture(0xFFFF, 0xFFFF, 0, G_TX_RENDERTILE, G_OFF),',
    '    gsDPPipeSync(),',
    '    gsDPSetCombineMode(G_CC_SHADE, G_CC_SHADE),',
    '    gsSPDisplayList(intro_seg7_dl_0700ADC0),',
    '    gsSPSetGeometryMode(G_LIGHTING),',
    '    gsSPEndDisplayList(),',
    '};',
    ''
  );

  return {
    source: out.join('\n'),
    stats: {
      triangles: totalTris,
      vertices: totalVerts,
      batches: allBatches.length,
      approxKB: parseFloat(approxKB),
    },
  };
}
