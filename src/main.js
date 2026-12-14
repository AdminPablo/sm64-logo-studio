import {
  SM64LogoEngine,
  SM64_PALETTE,
  TOP_DEFAULT_COLORS,
  MAIN_DEFAULT_COLORS,
  normalizeSM64Text,
} from './logoEngine.js';
import {
  computeN64HardwareStats,
  exportN64Fast3D,
} from './n64Exporter.js';

function createDefaultState() {
  return {
    useOriginalSuper64: false,
    bevelScale: 1.0,
    bevelStyle: 'n64',
    tiltX: 30,
    top: {
      text: 'SUPER',
      size: 0.488,
      spacing: -0.032,
      arch: 0.0,
      depth: 0.215,
      offsetX: 0,
      offsetY: 0,
      letters: [],
    },
    badge: {
      text: '64',
      size: 0.645,
      spacing: 0.045,
      depth: 0.215,
      faceColor: '#ff2822',
      rimColor: '#fff52e',
      offsetX: 0,
      offsetY: 0,
      letters: [],
    },
    main: {
      text: 'MARIO',
      size: 0.650,
      spacing: -0.048,
      arch: 0.0,
      depth: 0.215,
      offsetX: 0,
      offsetY: 0,
      letters: [],
    },
    selected: { section: 'main', index: 0 },
  };
}

const PRESETS = {
  scratch: {
    top: 'SUPER',
    main: 'SCRATCH',
    badge: '64',
    mainColors: ['#6c88ff', '#fff832', '#1cf426', '#ff2822', '#6c88ff', '#fff832', '#1cf426'],
  },
  mario: {
    top: 'SUPER',
    main: 'MARIO',
    badge: '64',
    // Exact original Super Mario 64 ROM colors (ROM contours already encode exact O size!)
    mainColors: ['#6c88ff', '#1cf426', '#fff832', '#ff2822', '#1cf426'],
  },
  luigi: {
    top: 'SUPER',
    main: 'LUIGI',
    badge: '64',
    mainColors: ['#1cf426', '#6c88ff', '#fff832', '#1cf426', '#ff2822'],
  },
  maker: {
    top: 'SUPER',
    main: 'MAKER',
    badge: '64',
    mainColors: ['#ff2822', '#fff832', '#6c88ff', '#1cf426', '#ff2822'],
  },
};

let state = createDefaultState();

function syncLetterArray(sectionObj, defaultColors) {
  const chars = [...sectionObj.text];
  const next = chars.map((_, idx) => {
    const existing = sectionObj.letters[idx];
    if (existing) {
      if (existing.scaleY == null) existing.scaleY = chars[idx] === 'P' ? 0.95 : 1;
      return existing;
    }
    return {
      color: defaultColors[idx % defaultColors.length],
      x: 0,
      y: 0,
      z: 0,
      rotZ: 0,
      scale: 1,
      scaleY: [...sectionObj.text][idx] === 'P' ? 0.95 : 1,
    };
  });
  sectionObj.letters = next;
}

function syncAllLetters() {
  syncLetterArray(state.top, TOP_DEFAULT_COLORS);
  syncLetterArray(state.badge, [state.badge.faceColor]);
  syncLetterArray(state.main, MAIN_DEFAULT_COLORS);
}

syncAllLetters();

// DOM references
const canvas = document.getElementById('gl-canvas');
const viewportWrap = document.getElementById('viewport-wrap');
const loadingOverlay = document.getElementById('loading-overlay');

const inpTop = document.getElementById('inp-top');
const inpBadge = document.getElementById('inp-badge');
const inpMain = document.getElementById('inp-main');
const chkOrigSuper64 = document.getElementById('chk-orig-super64');
const customTopFields = document.getElementById('custom-top-fields');
const accentWarn = document.getElementById('accent-warn');

const stripTopWrap = document.getElementById('strip-top-wrap');
const stripBadgeWrap = document.getElementById('strip-badge-wrap');
const stripTop = document.getElementById('strip-top');
const stripBadge = document.getElementById('strip-badge');
const stripMain = document.getElementById('strip-main');

const letterSwatches = document.getElementById('letter-swatches');
const letterColorPicker = document.getElementById('letter-color-picker');
const letX = document.getElementById('let-x');
const letY = document.getElementById('let-y');
const letZ = document.getElementById('let-z');
const letRotZ = document.getElementById('let-rotz');
const letScale = document.getElementById('let-scale');
const letScaleY = document.getElementById('let-scale-y');

const globMainSize = document.getElementById('glob-main-size');
const globSpacing = document.getElementById('glob-spacing');
const globBevel = document.getElementById('glob-bevel');
const globBevelStyle = document.getElementById('glob-bevel-style');
const globArch = document.getElementById('glob-arch');
const globDepth = document.getElementById('glob-depth');
const globTilt = document.getElementById('glob-tilt');
const globBadgeRim = document.getElementById('glob-badge-rim');

const btnBounce = document.getElementById('btn-bounce');
const btnResetCam = document.getElementById('btn-reset-cam');
const btnResetLetter = document.getElementById('btn-reset-letter');
const btnResetAll = document.getElementById('btn-reset-all');
const btnExportPng = document.getElementById('btn-export-png');
const btnExportPng4k = document.getElementById('btn-export-png-4k');
const btnExportN64 = document.getElementById('btn-export-n64');
const btnExport3d = document.getElementById('btn-export-3d');
const n64Badge = document.getElementById('n64-badge');
const n64StatsText = document.getElementById('n64-stats-text');
const btnExportVideo = document.getElementById('btn-export-video');
const videoBg = document.getElementById('video-bg');
const videoRes = document.getElementById('video-res');
const videoProgressWrap = document.getElementById('video-progress-wrap');
const videoProgressFill = document.getElementById('video-progress-fill');
const videoProgressLabel = document.getElementById('video-progress-label');

// Build classic palette swatches
SM64_PALETTE.forEach((swatch) => {
  const btn = document.createElement('button');
  btn.className = 'swatch';
  btn.style.background = swatch.hex;
  btn.title = swatch.name;
  btn.dataset.hex = swatch.hex;
  btn.addEventListener('click', () => {
    const letter = getSelectedLetter();
    if (!letter) return;
    letter.color = swatch.hex;
    updateAll();
  });
  letterSwatches.appendChild(btn);
});

function getSelectedLetter() {
  const { section, index } = state.selected;
  const sec = state[section];
  if (!sec || !sec.letters[index]) return null;
  return sec.letters[index];
}

function ensureValidSelection() {
  if (state.useOriginalSuper64 && (state.selected.section === 'top' || state.selected.section === 'badge')) {
    state.selected = { section: 'main', index: 0 };
  }
  const sec = state[state.selected.section];
  if (!sec || !sec.letters.length) {
    state.selected = { section: 'main', index: 0 };
    return;
  }
  if (state.selected.index >= sec.letters.length) {
    state.selected.index = Math.max(0, sec.letters.length - 1);
  }
}

function renderStrip(container, sectionName, sectionObj) {
  container.innerHTML = '';
  [...sectionObj.text].forEach((ch, idx) => {
    if (ch === ' ') return;
    const btn = document.createElement('button');
    btn.className = 'letter-chip';
    const isSel = state.selected.section === sectionName && state.selected.index === idx;
    if (isSel) btn.classList.add('active');
    btn.textContent = ch;
    btn.style.background = sectionObj.letters[idx]?.color || '#4169f5';
    btn.addEventListener('click', () => {
      state.selected = { section: sectionName, index: idx };
      updateAll();
    });
    container.appendChild(btn);
  });
}

function renderInspector() {
  ensureValidSelection();

  customTopFields.classList.toggle('disabled', state.useOriginalSuper64);
  stripTopWrap.classList.toggle('hidden', state.useOriginalSuper64 || !state.top.text.trim());
  stripBadgeWrap.classList.toggle('hidden', state.useOriginalSuper64 || !state.badge.text.trim());

  renderStrip(stripTop, 'top', state.top);
  renderStrip(stripBadge, 'badge', state.badge);
  renderStrip(stripMain, 'main', state.main);

  const letter = getSelectedLetter();
  if (!letter) return;

  letterColorPicker.value = letter.color;
  letterSwatches.querySelectorAll('.swatch').forEach((el) => {
    el.classList.toggle('active', el.dataset.hex.toLowerCase() === letter.color.toLowerCase());
  });

  letX.value = letter.x;
  document.getElementById('let-x-val').textContent = letter.x.toFixed(2);
  letY.value = letter.y;
  document.getElementById('let-y-val').textContent = letter.y.toFixed(2);
  letZ.value = letter.z;
  document.getElementById('let-z-val').textContent = letter.z.toFixed(2);
  letRotZ.value = letter.rotZ;
  document.getElementById('let-rotz-val').textContent = `${letter.rotZ}°`;
  letScale.value = letter.scale;
  document.getElementById('let-scale-val').textContent = letter.scale.toFixed(2);
  const selectedChar = [...state[state.selected.section].text][state.selected.index];
  const selectedScaleY = letter.scaleY ?? (selectedChar === 'P' ? 0.95 : 1);
  letScaleY.value = selectedScaleY;
  document.getElementById('let-scale-y-val').textContent = selectedScaleY.toFixed(2);

  globMainSize.value = state.main.size;
  document.getElementById('glob-main-size-val').textContent = state.main.size.toFixed(2);
  globSpacing.value = state.main.spacing;
  document.getElementById('glob-spacing-val').textContent = state.main.spacing.toFixed(3);
  globBevel.value = state.bevelScale;
  document.getElementById('glob-bevel-val').textContent = state.bevelScale.toFixed(2);
  globBevelStyle.value = state.bevelStyle;
  globArch.value = state.main.arch;
  document.getElementById('glob-arch-val').textContent = state.main.arch.toFixed(2);
  globDepth.value = state.main.depth;
  document.getElementById('glob-depth-val').textContent = state.main.depth.toFixed(3);
  globTilt.value = state.tiltX;
  document.getElementById('glob-tilt-val').textContent = `${state.tiltX}°`;
  globBadgeRim.value = state.badge.rimColor;
}

const engine = new SM64LogoEngine(canvas, (section, index) => {
  state.selected = { section, index };
  updateAll();
});

function updateN64Stats() {
  if (!n64StatsText || !engine.marioFont) return;
  try {
    const stats = computeN64HardwareStats(engine);
    n64Badge.textContent = stats.hardwareSafe ? '✓ N64 F3D Real' : '⚠ Carga alta N64';
    n64Badge.classList.toggle('warn', !stats.hardwareSafe);
    n64StatsText.textContent =
      `${stats.triangles} tris (ROM original: 1037) · ${stats.vertices} vértices RSP · ` +
      `${stats.batches} batches (≤16 vtx) · ~${stats.approxKB.toFixed(1)} KB Segment 7 · sin tapa trasera`;
  } catch (err) {
    console.warn('No se pudieron calcular estadísticas N64:', err);
  }
}

function updateAll() {
  syncAllLetters();
  renderInspector();
  engine.rebuild(state);
  updateN64Stats();
}

// Handle text inputs
function bindTextInput(inputEl, sectionKey) {
  inputEl.addEventListener('input', () => {
    const raw = inputEl.value.toUpperCase();
    const { text, replaced } = normalizeSM64Text(raw);
    accentWarn.classList.toggle('hidden', !replaced);
    state[sectionKey].text = text;
    updateAll();
  });
}

bindTextInput(inpTop, 'top');
bindTextInput(inpBadge, 'badge');
bindTextInput(inpMain, 'main');

chkOrigSuper64.addEventListener('change', () => {
  state.useOriginalSuper64 = chkOrigSuper64.checked;
  updateAll();
});

// Per-letter controls
letterColorPicker.addEventListener('input', () => {
  const letter = getSelectedLetter();
  if (!letter) return;
  letter.color = letterColorPicker.value;
  updateAll();
});

function bindLetterSlider(el, prop, parseFn = parseFloat) {
  el.addEventListener('input', () => {
    const letter = getSelectedLetter();
    if (!letter) return;
    letter[prop] = parseFn(el.value);
    updateAll();
  });
}

bindLetterSlider(letX, 'x');
bindLetterSlider(letY, 'y');
bindLetterSlider(letZ, 'z');
bindLetterSlider(letRotZ, 'rotZ', (v) => parseInt(v, 10));
bindLetterSlider(letScale, 'scale');
bindLetterSlider(letScaleY, 'scaleY');

btnResetLetter.addEventListener('click', () => {
  const letter = getSelectedLetter();
  if (!letter) return;
  letter.x = 0;
  letter.y = 0;
  letter.z = 0;
  letter.rotZ = 0;
  letter.scale = 1;
  letter.scaleY = [...state[state.selected.section].text][state.selected.index] === 'P' ? 0.95 : 1;
  updateAll();
});

// Global sliders
globMainSize.addEventListener('input', () => {
  state.main.size = parseFloat(globMainSize.value);
  updateAll();
});

globSpacing.addEventListener('input', () => {
  state.main.spacing = parseFloat(globSpacing.value);
  state.top.spacing = state.main.spacing * 0.72;
  updateAll();
});

globBevel.addEventListener('input', () => {
  state.bevelScale = parseFloat(globBevel.value);
  updateAll();
});

globBevelStyle.addEventListener('change', () => {
  state.bevelStyle = globBevelStyle.value;
  updateAll();
});

globArch.addEventListener('input', () => {
  state.main.arch = parseFloat(globArch.value);
  updateAll();
});

globDepth.addEventListener('input', () => {
  const d = parseFloat(globDepth.value);
  state.main.depth = d;
  state.top.depth = d;
  state.badge.depth = d * 1.09;
  updateAll();
});

globTilt.addEventListener('input', () => {
  state.tiltX = parseInt(globTilt.value, 10);
  updateAll();
});

globBadgeRim.addEventListener('input', () => {
  state.badge.rimColor = globBadgeRim.value;
  updateAll();
});

btnResetAll.addEventListener('click', () => {
  state = createDefaultState();
  inpTop.value = state.top.text;
  inpBadge.value = state.badge.text;
  inpMain.value = state.main.text;
  chkOrigSuper64.checked = state.useOriginalSuper64;
  accentWarn.classList.add('hidden');
  engine.resetCamera();
  updateAll();
});

// Presets
document.querySelectorAll('[data-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const p = PRESETS[btn.dataset.preset];
    if (!p) return;
    state.top.text = p.top;
    state.main.text = p.main;
    state.badge.text = p.badge;
    state.top.letters = [];
    state.main.letters = [...p.main].map((_, idx) => ({
      color: (p.mainColors && p.mainColors[idx]) || MAIN_DEFAULT_COLORS[idx % MAIN_DEFAULT_COLORS.length],
      x: (p.mainOverrides && p.mainOverrides[idx]?.x) || 0,
      y: (p.mainOverrides && p.mainOverrides[idx]?.y) || 0,
      z: (p.mainOverrides && p.mainOverrides[idx]?.z) || 0,
      rotZ: (p.mainOverrides && p.mainOverrides[idx]?.rotZ) || 0,
      scale: (p.mainOverrides && p.mainOverrides[idx]?.scale) ?? 1,
      scaleY: (p.mainOverrides && p.mainOverrides[idx]?.scaleY) ?? ([...p.main][idx] === 'P' ? 0.95 : 1),
    }));
    state.badge.letters = [];
    inpTop.value = p.top;
    inpMain.value = p.main;
    inpBadge.value = p.badge;
    state.selected = { section: 'main', index: 0 };
    updateAll();
  });
});

// Background selector
document.querySelectorAll('[data-bg]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-bg]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const mode = btn.dataset.bg;
    viewportWrap.className = `viewport-wrap bg-${mode}`;
    engine.setBackground(mode);
  });
});

// Bounce animation preview
btnBounce.addEventListener('click', () => {
  btnBounce.disabled = true;
  btnBounce.textContent = 'Reproduciendo…';
  engine.playBounce(() => {
    btnBounce.disabled = false;
    btnBounce.textContent = '▶ Probar rebote N64';
  });
});

btnResetCam.addEventListener('click', () => engine.resetCamera());

// PNG Export
function downloadDataUrl(url, filename) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function makeFilename(ext) {
  const parts = [
    state.useOriginalSuper64 ? 'SUPER' : state.top.text.trim(),
    state.main.text.trim(),
    state.useOriginalSuper64 ? '64' : state.badge.text.trim(),
  ].filter(Boolean);
  const slug = parts.join('_').replace(/[^A-Z0-9_-]/gi, '') || 'SM64_LOGO';
  return `${slug}.${ext}`;
}

btnExportPng.addEventListener('click', () => {
  const url = engine.exportPNG(1920, 1080, true);
  downloadDataUrl(url, makeFilename('png'));
});

btnExportPng4k.addEventListener('click', () => {
  const url = engine.exportPNG(3840, 2160, true);
  downloadDataUrl(url, makeFilename('4k.png'));
});

// Native Nintendo 64 Fast3D Display List export (zero Blender / zero Fast64)
btnExportN64.addEventListener('click', () => {
  const originalLabel = btnExportN64.textContent;
  btnExportN64.disabled = true;
  btnExportN64.textContent = 'Compilando Fast3D…';
  try {
    const titleLabel = [
      state.useOriginalSuper64 ? 'SUPER' : state.top.text.trim(),
      state.main.text.trim(),
      state.useOriginalSuper64 ? '64' : state.badge.text.trim(),
    ].filter(Boolean).join(' ');
    const { source } = exportN64Fast3D(engine, titleLabel);
    const blob = new Blob([source], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    downloadDataUrl(url, makeFilename('n64.inc.c'));
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch (err) {
    console.error('Error exporting N64 Fast3D:', err);
    alert(`No se pudo generar el código Fast3D N64: ${err.message}`);
  } finally {
    btnExportN64.disabled = false;
    btnExportN64.textContent = originalLabel;
  }
});

// 3D model export for Blender / Fast64 modding workflow
btnExport3d.addEventListener('click', async () => {
  const originalLabel = btnExport3d.textContent;
  btnExport3d.disabled = true;
  btnExport3d.textContent = 'Preparando modelo 3D…';
  try {
    const arrayBuffer = await engine.exportGLB();
    const blob = new Blob([arrayBuffer], { type: 'model/gltf-binary' });
    const url = URL.createObjectURL(blob);
    downloadDataUrl(url, makeFilename('glb'));
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch (err) {
    console.error('Error exporting SM64 GLB:', err);
    alert(`No se pudo exportar el modelo 3D: ${err.message}`);
  } finally {
    btnExport3d.disabled = false;
    btnExport3d.textContent = originalLabel;
  }
});

// Optional Video Export
btnExportVideo.addEventListener('click', async () => {
  const [w, h] = videoRes.value.split('x').map(Number);
  btnExportVideo.disabled = true;
  videoProgressWrap.classList.remove('hidden');
  videoProgressFill.style.width = '0%';
  videoProgressLabel.textContent = '0%';

  try {
    const { blob, ext } = await engine.exportBounceVideo({
      width: w,
      height: h,
      bgMode: videoBg.value,
      onProgress: (p) => {
        const pct = Math.round(p * 100);
        videoProgressFill.style.width = `${pct}%`;
        videoProgressLabel.textContent = `${pct}%`;
      },
    });
    const url = URL.createObjectURL(blob);
    downloadDataUrl(url, makeFilename(ext));
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (err) {
    alert(`Error al exportar el vídeo: ${err.message}`);
  } finally {
    btnExportVideo.disabled = false;
    setTimeout(() => videoProgressWrap.classList.add('hidden'), 1500);
  }
});

// Resize observer
const ro = new ResizeObserver((entries) => {
  for (const entry of entries) {
    const { width, height } = entry.contentRect;
    engine.resize(width, height);
  }
});
ro.observe(viewportWrap);

// Initialize engine
engine
  .init()
  .then(() => {
    const rect = viewportWrap.getBoundingClientRect();
    engine.resize(rect.width, rect.height);
    engine.setBackground('checker');
    updateAll();
    loadingOverlay.classList.add('hidden');
  })
  .catch((err) => {
    loadingOverlay.innerHTML = `<span style="color:#ff7b7b">Error cargando recursos: ${err.message}</span>`;
    console.error(err);
  });
