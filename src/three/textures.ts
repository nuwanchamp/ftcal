import * as THREE from 'three';

export interface AnatomyTextureSet {
  fiberColorMap: THREE.CanvasTexture;
  fiberBumpMap: THREE.CanvasTexture;
  fiberRoughnessMap: THREE.CanvasTexture;
  glowFiberMap: THREE.CanvasTexture;
  contactShadowMap: THREE.CanvasTexture;
  studioBackdropStudio: THREE.CanvasTexture;
  studioBackdropObsidian: THREE.CanvasTexture;
  dispose: () => void;
}

function hash2d(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * Generates seamless directional muscle-fiber striation maps, studio cyclorama
 * gradients, and soft ground contact shadow — 100% procedural (zero external files).
 */
export function createAnatomyTextures(maxAnisotropy: number): AnatomyTextureSet {
  const size = 512;

  // 1. Muscle fiber albedo + bump + roughness canvases
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;

  const glowCanvas = document.createElement('canvas');
  glowCanvas.width = size;
  glowCanvas.height = size;
  const gCtx = glowCanvas.getContext('2d')!;

  // Base charcoal fill
  cCtx.fillStyle = '#31353a';
  cCtx.fillRect(0, 0, size, size);

  bCtx.fillStyle = '#7f7f7f';
  bCtx.fillRect(0, 0, size, size);

  rCtx.fillStyle = '#999999';
  rCtx.fillRect(0, 0, size, size);

  gCtx.fillStyle = '#c8ff00';
  gCtx.fillRect(0, 0, size, size);

  // Draw organic vertical muscle fiber bundles & striations
  const strandCount = 128;
  for (let i = 0; i < strandCount; i++) {
    const xBase = (i / strandCount) * size;
    const width = 1.6 + hash2d(i, 1.3) * 3.8;
    const bundlePhase = Math.sin((i / strandCount) * Math.PI * 12) * 0.5 + 0.5;
    const shade = 38 + Math.floor(hash2d(i, 7.1) * 24 + bundlePhase * 18);
    const bumpVal = 95 + Math.floor(hash2d(i, 3.7) * 75 + bundlePhase * 55);
    const roughVal = 115 + Math.floor((1 - bundlePhase) * 65 + hash2d(i, 9.2) * 35);
    const glowVal = 165 + Math.floor(bundlePhase * 70 + hash2d(i, 4.4) * 20);

    const waveAmp = 2.0 + hash2d(i, 5.5) * 4.5;
    const waveFreq = (Math.PI * 2) / size;

    const strokeCurve = (ctx: CanvasRenderingContext2D, color: string, lineW: number) => {
      ctx.beginPath();
      for (let y = 0; y <= size; y += 16) {
        const offset = Math.sin(y * waveFreq + i * 0.4) * waveAmp;
        const px = xBase + offset;
        if (y === 0) ctx.moveTo(px, y);
        else ctx.lineTo(px, y);
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = lineW;
      ctx.stroke();
    };

    strokeCurve(cCtx, `rgb(${shade}, ${shade + 2}, ${shade + 5})`, width);
    strokeCurve(bCtx, `rgb(${bumpVal}, ${bumpVal}, ${bumpVal})`, width * 0.9);
    strokeCurve(rCtx, `rgb(${roughVal}, ${roughVal}, ${roughVal})`, width * 0.85);
    strokeCurve(
      gCtx,
      `rgb(${Math.min(255, Math.floor(glowVal * 0.86))}, ${Math.min(255, glowVal)}, ${Math.floor(glowVal * 0.12)})`,
      width * 0.95,
    );

    // Subtle deep fascia grooves between major fiber bundles
    if (i % 8 === 0) {
      strokeCurve(cCtx, 'rgba(14, 16, 19, 0.55)', 2.4);
      strokeCurve(bCtx, 'rgba(28, 28, 28, 0.7)', 2.6);
      strokeCurve(rCtx, 'rgba(215, 215, 215, 0.65)', 2.4);
      strokeCurve(gCtx, 'rgba(110, 145, 10, 0.65)', 2.2);
    }
  }

  // Subtle cross-tendon sheen toward top & bottom poles (UV.y 0 and 1)
  const tendonGrad = cCtx.createLinearGradient(0, 0, 0, size);
  tendonGrad.addColorStop(0, 'rgba(180, 185, 190, 0.28)');
  tendonGrad.addColorStop(0.14, 'rgba(40, 44, 48, 0)');
  tendonGrad.addColorStop(0.86, 'rgba(40, 44, 48, 0)');
  tendonGrad.addColorStop(1, 'rgba(180, 185, 190, 0.28)');
  cCtx.fillStyle = tendonGrad;
  cCtx.fillRect(0, 0, size, size);

  const fiberColorMap = new THREE.CanvasTexture(colorCanvas);
  fiberColorMap.colorSpace = THREE.SRGBColorSpace;
  fiberColorMap.wrapS = THREE.RepeatWrapping;
  fiberColorMap.wrapT = THREE.ClampToEdgeWrapping;
  fiberColorMap.anisotropy = maxAnisotropy;

  const fiberBumpMap = new THREE.CanvasTexture(bumpCanvas);
  fiberBumpMap.wrapS = THREE.RepeatWrapping;
  fiberBumpMap.wrapT = THREE.ClampToEdgeWrapping;
  fiberBumpMap.anisotropy = maxAnisotropy;

  const fiberRoughnessMap = new THREE.CanvasTexture(roughCanvas);
  fiberRoughnessMap.wrapS = THREE.RepeatWrapping;
  fiberRoughnessMap.wrapT = THREE.ClampToEdgeWrapping;
  fiberRoughnessMap.anisotropy = maxAnisotropy;

  const glowFiberMap = new THREE.CanvasTexture(glowCanvas);
  glowFiberMap.colorSpace = THREE.SRGBColorSpace;
  glowFiberMap.wrapS = THREE.RepeatWrapping;
  glowFiberMap.wrapT = THREE.ClampToEdgeWrapping;
  glowFiberMap.anisotropy = maxAnisotropy;

  // 2. Soft radial contact shadow beneath feet / equipment
  const shadowCanvas = document.createElement('canvas');
  shadowCanvas.width = 256;
  shadowCanvas.height = 256;
  const sCtx = shadowCanvas.getContext('2d')!;
  const sGrad = sCtx.createRadialGradient(128, 128, 10, 128, 128, 124);
  sGrad.addColorStop(0, 'rgba(0, 0, 0, 0.62)');
  sGrad.addColorStop(0.38, 'rgba(0, 0, 0, 0.34)');
  sGrad.addColorStop(0.72, 'rgba(0, 0, 0, 0.08)');
  sGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  sCtx.fillStyle = sGrad;
  sCtx.fillRect(0, 0, 256, 256);
  const contactShadowMap = new THREE.CanvasTexture(shadowCanvas);

  // 3. Studio cyclorama background textures (matching attached reference grey!)
  const makeBackdrop = (top: string, mid: string, bottom: string, halo: string) => {
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 512;
    bgCanvas.height = 512;
    const ctx = bgCanvas.getContext('2d')!;
    const vGrad = ctx.createLinearGradient(0, 0, 0, 512);
    vGrad.addColorStop(0, top);
    vGrad.addColorStop(0.45, mid);
    vGrad.addColorStop(0.84, mid);
    vGrad.addColorStop(1, bottom);
    ctx.fillStyle = vGrad;
    ctx.fillRect(0, 0, 512, 512);

    const rGrad = ctx.createRadialGradient(256, 215, 30, 256, 235, 310);
    rGrad.addColorStop(0, halo);
    rGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rGrad;
    ctx.fillRect(0, 0, 512, 512);

    const tex = new THREE.CanvasTexture(bgCanvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };

  // Clean white medical-atlas cyclorama
  const studioBackdropStudio = makeBackdrop(
    '#eeeeee',
    '#f7f7f7',
    '#dedede',
    'rgba(255, 255, 255, 0.55)',
  );

  const studioBackdropObsidian = makeBackdrop(
    '#14171a',
    '#202429',
    '#0e1013',
    'rgba(78, 86, 94, 0.34)',
  );

  return {
    fiberColorMap,
    fiberBumpMap,
    fiberRoughnessMap,
    glowFiberMap,
    contactShadowMap,
    studioBackdropStudio,
    studioBackdropObsidian,
    dispose: () => {
      fiberColorMap.dispose();
      fiberBumpMap.dispose();
      fiberRoughnessMap.dispose();
      glowFiberMap.dispose();
      contactShadowMap.dispose();
      studioBackdropStudio.dispose();
      studioBackdropObsidian.dispose();
    },
  };
}
