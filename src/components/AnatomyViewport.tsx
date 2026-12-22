import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { MUSCLES } from '../data/calisthenicsData';
import {
  EXERCISE_SUB_MUSCLES,
  MUSCLE_TO_SUBS,
  SUB_MUSCLES,
} from '../data/subMuscles';
import type {
  CameraPreset,
  Exercise,
  MuscleId,
  StancePreset,
  StudioTheme,
  SubMuscleId,
} from '../types/anatomy';
import { buildEquipmentRig, MAT_TOP } from '../three/equipment';
import { GroundContactSolver, supportFor } from '../three/groundContact';
import {
  applyPoseDamped,
  evaluateExercisePose,
  getStancePose,
} from '../three/exerciseAnimations';
import {
  loadRealMuscleHumanoid,
  type RealHumanoidRig,
} from '../three/realMuscleRig';
import { createAnatomyTextures } from '../three/textures';

export interface CameraRequest {
  id: number;
  azimuth: number;
  polar: number;
  distance: number;
  targetY: number;
}

interface AnatomyViewportProps {
  selectedMuscle: MuscleId | null;
  selectedSubMuscle: SubMuscleId | null;
  hoveredSubMuscle: SubMuscleId | null;
  activeExercise: Exercise | null;
  stance: StancePreset;
  studioTheme: StudioTheme;
  isPlaying: boolean;
  speed: number;
  scrubPhase: number | null;
  drawerOpen: boolean;
  cameraRequest: CameraRequest | null;
  cameraPreset: CameraPreset;
  onSelectSubMuscle: (subId: SubMuscleId | null) => void;
  onHoverSubMuscle: (subId: SubMuscleId | null) => void;
  onPhaseChange: (phase: number) => void;
}

// Reusable scratch math objects (zero allocations inside frame loop)
const _projVec = new THREE.Vector3();
const _desiredCamPos = new THREE.Vector3();
const _desiredTarget = new THREE.Vector3();
const _pointer = new THREE.Vector2();
const _colorTarget = new THREE.Color();
const _emissiveTarget = new THREE.Color();

// Anatomy-atlas highlight palette: deep crimson primary, softer reds for secondary/hover/siblings
const _siblingColor = new THREE.Color(0xdd968c);
const _hoverColor = new THREE.Color(0xd0372b);
const _secondaryColor = new THREE.Color(0xd2584a);
const _primaryColor = new THREE.Color(0xb3130c);

const _blackEm = new THREE.Color(0x000000);
const _primaryEm = new THREE.Color(0x6e0905);
const _secondaryEm = new THREE.Color(0x4a0a06);

const ALL_SUB_MUSCLE_IDS = Object.keys(SUB_MUSCLES) as SubMuscleId[];

export function AnatomyViewport({
  selectedMuscle,
  selectedSubMuscle,
  hoveredSubMuscle,
  activeExercise,
  stance,
  studioTheme,
  isPlaying,
  speed,
  scrubPhase,
  drawerOpen,
  cameraRequest,
  onSelectSubMuscle,
  onHoverSubMuscle,
  onPhaseChange,
}: AnatomyViewportProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const labelRef = useRef<HTMLDivElement | null>(null);
  const labelTextRef = useRef<HTMLSpanElement | null>(null);
  const labelSubRef = useRef<HTMLSpanElement | null>(null);
  const [contextLost, setContextLost] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const propsRef = useRef({
    selectedMuscle,
    selectedSubMuscle,
    hoveredSubMuscle,
    activeExercise,
    stance,
    studioTheme,
    isPlaying,
    speed,
    scrubPhase,
    drawerOpen,
    onSelectSubMuscle,
    onHoverSubMuscle,
    onPhaseChange,
  });
  propsRef.current = {
    selectedMuscle,
    selectedSubMuscle,
    hoveredSubMuscle,
    activeExercise,
    stance,
    studioTheme,
    isPlaying,
    speed,
    scrubPhase,
    drawerOpen,
    onSelectSubMuscle,
    onHoverSubMuscle,
    onPhaseChange,
  };

  const camTransitionRef = useRef<{
    active: boolean;
    azimuth: number;
    polar: number;
    distance: number;
    targetY: number;
  }>({
    active: false,
    azimuth: 0.14,
    polar: 1.46,
    distance: 3.45,
    targetY: 0.96,
  });

  const lastCamReqIdRef = useRef<number>(-1);
  useEffect(() => {
    if (cameraRequest && cameraRequest.id !== lastCamReqIdRef.current) {
      lastCamReqIdRef.current = cameraRequest.id;
      camTransitionRef.current = {
        active: true,
        azimuth: cameraRequest.azimuth,
        polar: cameraRequest.polar,
        distance: cameraRequest.distance,
        targetY: cameraRequest.targetY,
      };
    }
  }, [cameraRequest]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = (() => {
      try {
        const probe = document.createElement('canvas');
        const gl = probe.getContext('webgl2');
        if (!gl) return true;
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
        const gpu = String(gl.getParameter(param));
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
      } catch {
        return true;
      }
    })();

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 0.92;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.touchAction = 'none';
    container.appendChild(renderer.domElement);

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      setContextLost(true);
    };
    const handleContextRestored = () => {
      setContextLost(false);
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

    const scene = new THREE.Scene();
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const textures = createAnatomyTextures(maxAniso);

    const isDarkInit = propsRef.current.studioTheme === 'obsidian';
    scene.background = isDarkInit
      ? textures.studioBackdropObsidian
      : textures.studioBackdropStudio;
    scene.fog = new THREE.Fog(isDarkInit ? 0x14171a : 0xf1f1f1, 8, 18);

    // Studio Environment Reflection
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    scene.environmentIntensity = isDarkInit ? 1.0 : 0.32;
    pmremGenerator.dispose();

    const initialAspect = container.clientWidth / Math.max(1, container.clientHeight);
    const camera = new THREE.PerspectiveCamera(
      initialAspect < 0.72 ? 42 : 34,
      initialAspect,
      0.1,
      40,
    );
    camera.position.set(0.5, 1.32, initialAspect < 0.72 ? 3.8 : 3.4);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.enablePan = false;
    controls.minDistance = 1.55;
    controls.maxDistance = 6.5;
    controls.minPolarAngle = 0.25;
    controls.maxPolarAngle = Math.PI / 2 - 0.03;
    controls.target.set(0, 0.96, 0);
    controls.update();

    const cancelTransition = () => {
      camTransitionRef.current.active = false;
    };
    controls.addEventListener('start', cancelTransition);

    // Sculptural 3-Point Studio Lighting Rig + Strong Dual Rim Highlights
    const hemiLight = new THREE.HemisphereLight(
      isDarkInit ? 0xd9e4f0 : 0xffffff,
      isDarkInit ? 0x181b1f : 0x6f7174,
      isDarkInit ? 0.52 : 0.6,
    );
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xffffff, isDarkInit ? 1.95 : 2.1);
    keyLight.position.set(3.2, 5.2, 3.8);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.left = -2.2;
    keyLight.shadow.camera.right = 2.2;
    keyLight.shadow.camera.top = 3.0;
    keyLight.shadow.camera.bottom = -0.6;
    keyLight.shadow.camera.near = 1.0;
    keyLight.shadow.camera.far = 14;
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xffffff, 0.55);
    fillLight.position.set(-3.8, 2.6, 2.4);
    scene.add(fillLight);

    const rimLightL = new THREE.DirectionalLight(0xffffff, isDarkInit ? 2.35 : 0.75);
    rimLightL.position.set(-2.5, 3.8, -3.2);
    scene.add(rimLightL);

    const rimLightR = new THREE.DirectionalLight(0xffffff, isDarkInit ? 1.85 : 0.6);
    rimLightR.position.set(2.5, 3.4, -3.0);
    scene.add(rimLightR);

    // Localized warm red bounce light near selected muscle
    const accentLight = new THREE.PointLight(0xff3a2a, 0, 1.2, 2);
    scene.add(accentLight);

    // === Studio Floor & Grounding ===
    const floorGeo = new THREE.CircleGeometry(10, 64);
    const floorMat = new THREE.MeshStandardMaterial({
      color: isDarkInit ? 0x1a1d21 : 0xe9e9e9,
      roughness: 0.9,
      metalness: 0.08,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    const ringGeo = new THREE.RingGeometry(0.92, 0.934, 72);
    const ringMat = new THREE.MeshBasicMaterial({
      color: isDarkInit ? 0xffffff : 0x9a9a9a,
      transparent: true,
      opacity: isDarkInit ? 0.2 : 0.22,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.002;
    scene.add(ring);

    const shadowPlaneGeo = new THREE.PlaneGeometry(1.9, 1.9);
    const shadowPlaneMat = new THREE.MeshBasicMaterial({
      map: textures.contactShadowMap,
      transparent: true,
      depthWrite: false,
      opacity: 0.42,
    });
    const shadowPlane = new THREE.Mesh(shadowPlaneGeo, shadowPlaneMat);
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = 0.003;
    scene.add(shadowPlane);

    const equipment = buildEquipmentRig();
    scene.add(equipment.group);

    // Async load real 177-muscle sculpted human rig from local /models/muscles.glb
    let disposed = false;
    let rig: RealHumanoidRig | null = null;
    let ground: GroundContactSolver | null = null;
    let appliedPaletteTheme: StudioTheme | null = null;

    loadRealMuscleHumanoid(maxAniso)
      .then((loadedRig) => {
        if (disposed) {
          loadedRig.dispose();
          return;
        }
        rig = loadedRig;
        ground = new GroundContactSolver(rig.joints, rig.contactProbes, rig.hands.grip);
        rig.applyPalette(propsRef.current.studioTheme);
        appliedPaletteTheme = propsRef.current.studioTheme;
        scene.add(rig.sceneNode);
        // Immediately seat into initial hero stance!
        applyPoseDamped(rig.joints, getStancePose(propsRef.current.stance, 0), 999, 1, rig.hands);
        setIsLoading(false);
        if (!isSoftwareGl) {
          try {
            renderer.compile(scene, camera);
          } catch (compileErr) {
            console.warn('WebGL precompile skipped:', compileErr);
          }
        }
      })
      .catch((err) => {
        console.error('3D anatomy rig failed to load:', err);
        if (!disposed) {
          setLoadError(err instanceof Error ? err.message : 'Unable to load 3D anatomy model.');
          setIsLoading(false);
        }
      });

    // === Direct 3D Raycasting on all Fine-Grained Skeletal Sub-Muscle Meshes ===
    const raycaster = new THREE.Raycaster();
    raycaster.layers.set(1);

    const pickSubMuscleAtPointer = (ev: PointerEvent): SubMuscleId | null => {
      if (!rig) return null;
      const rect = renderer.domElement.getBoundingClientRect();
      _pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      _pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(_pointer, camera);
      rig.refreshPickBounds();
      const hits = raycaster.intersectObjects(rig.selectableMeshes, false);
      if (hits.length === 0) return null;
      return (hits[0].object.userData.subMuscleId as SubMuscleId | undefined) ?? null;
    };

    let pointerDownX = 0;
    let pointerDownY = 0;
    let lastMoveCheck = 0;

    const handlePointerDown = (ev: PointerEvent) => {
      pointerDownX = ev.clientX;
      pointerDownY = ev.clientY;
    };

    const handlePointerUp = (ev: PointerEvent) => {
      const dx = ev.clientX - pointerDownX;
      const dy = ev.clientY - pointerDownY;
      const maxSq = ev.pointerType === 'touch' ? 121 : 25;
      if (dx * dx + dy * dy > maxSq) return;
      const hitSub = pickSubMuscleAtPointer(ev);
      if (hitSub) propsRef.current.onSelectSubMuscle(hitSub);
    };

    const handlePointerMove = (ev: PointerEvent) => {
      if (ev.pointerType === 'touch') return;
      const now = performance.now();
      if (now - lastMoveCheck < 50) return;
      lastMoveCheck = now;
      const hitSub = pickSubMuscleAtPointer(ev);
      renderer.domElement.style.cursor = hitSub ? 'pointer' : 'grab';
      if (hitSub !== propsRef.current.hoveredSubMuscle) {
        propsRef.current.onHoverSubMuscle(hitSub);
      }
    };

    renderer.domElement.addEventListener('pointerdown', handlePointerDown);
    renderer.domElement.addEventListener('pointerup', handlePointerUp);
    renderer.domElement.addEventListener('pointermove', handlePointerMove);

    const handleResize = () => {
      if (!container) return;
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      const aspect = w / h;
      camera.aspect = aspect;
      camera.fov = aspect < 0.72 ? 42 : 34;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);

    // === Frame Loop with Software-WebGL Pacing ===
    let frameId = 0;
    let animPhase = 0;
    let lastTime = performance.now();
    let lastPhaseEmit = 0;
    let appliedTheme: StudioTheme = propsRef.current.studioTheme;
    let appliedEquipment = '';
    // Floor support of the current exercise, faded in over a short blend when it changes
    // (the blend also re-seats pinned hands / feet)
    let appliedSupportFor: string | undefined;
    let supportBlend = 1;

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const status = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (status === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    };

    const tick = () => {
      if (disposed) return;
      const now = performance.now();
      const delta = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      const elapsedSec = now / 1000;

      const state = propsRef.current;

      // 1. Studio Theme mood
      if (state.studioTheme !== appliedTheme) {
        appliedTheme = state.studioTheme;
        if (appliedTheme === 'studio') {
          scene.background = textures.studioBackdropStudio;
          (scene.fog as THREE.Fog).color.setHex(0xf1f1f1);
          floorMat.color.setHex(0xe9e9e9);
          hemiLight.color.setHex(0xffffff);
          hemiLight.groundColor.setHex(0x6f7174);
          hemiLight.intensity = 0.6;
          keyLight.intensity = 2.1;
          rimLightL.intensity = 0.75;
          rimLightR.intensity = 0.6;
          scene.environmentIntensity = 0.32;
          ringMat.color.setHex(0x9a9a9a);
          ringMat.opacity = 0.22;
        } else {
          scene.background = textures.studioBackdropObsidian;
          (scene.fog as THREE.Fog).color.setHex(0x14171a);
          floorMat.color.setHex(0x1a1d21);
          hemiLight.color.setHex(0xd9e4f0);
          hemiLight.groundColor.setHex(0x181b1f);
          hemiLight.intensity = 0.52;
          keyLight.intensity = 1.95;
          rimLightL.intensity = 2.35;
          rimLightR.intensity = 1.85;
          scene.environmentIntensity = 1.0;
          ringMat.color.setHex(0xffffff);
          ringMat.opacity = 0.2;
        }
      }

      // 2. Sync active equipment
      const desiredEq = state.activeExercise ? state.activeExercise.equipment : 'none';
      if (desiredEq !== appliedEquipment) {
        appliedEquipment = desiredEq;
        equipment.setActive(desiredEq);
      }
      const support = supportFor(state.activeExercise?.animationId ?? null);
      const supportKey = state.activeExercise?.id ?? '';
      if (supportKey !== appliedSupportFor) {
        // Blend only between poses (not on the first frame after loading)
        supportBlend = appliedSupportFor === undefined ? 1 : 0;
        appliedSupportFor = supportKey;
        equipment.setProp(support?.prop ?? null);
      }
      supportBlend = Math.min(1, supportBlend + delta / 0.5);

      // 3. Animate real sculpted skeletal muscle rig!
      if (rig && appliedPaletteTheme !== state.studioTheme) {
        appliedPaletteTheme = state.studioTheme;
        rig.applyPalette(state.studioTheme);
      }
      if (rig) {
        let targetPose;
        if (state.activeExercise) {
          if (state.scrubPhase !== null) {
            animPhase = state.scrubPhase;
          } else if (state.isPlaying) {
            animPhase =
              (animPhase + (delta * state.speed) / state.activeExercise.cycleDuration) % 1;
            if (now - lastPhaseEmit > 90) {
              lastPhaseEmit = now;
              state.onPhaseChange(animPhase);
            }
          }
          targetPose = evaluateExercisePose(state.activeExercise.animationId, animPhase);
        } else {
          targetPose = getStancePose(state.stance, elapsedSec);
        }

        // Undo last frame's floor contact first: damping continues from the authored pose
        ground?.restore();
        applyPoseDamped(rig.joints, targetPose, state.activeExercise ? 11 : 7, delta, rig.hands);
        rig.root.updateMatrixWorld(true);

        // Rest hands / feet on the floor or mat: no sinking in, no hovering above it
        if (ground) {
          const floorY = desiredEq === 'floor' ? MAT_TOP : 0;
          const animating = state.activeExercise && state.scrubPhase === null && state.isPlaying;
          ground.apply(floorY, support, {
            weight: supportBlend * supportBlend * (3 - 2 * supportBlend),
            pinDt: animating ? delta * state.speed : 0,
          });
          rig.root.updateMatrixWorld(true);
        }

        // 4. Update neon lime emissive glow smoothly on every fine-grained sub-muscle head!
        const exSubMap = state.activeExercise
          ? EXERCISE_SUB_MUSCLES[state.activeExercise.id]
          : null;
        const primarySet: SubMuscleId[] = state.activeExercise
          ? (exSubMap?.primary ?? [])
          : state.selectedSubMuscle
            ? [state.selectedSubMuscle]
            : state.selectedMuscle
              ? MUSCLE_TO_SUBS[state.selectedMuscle]
              : [];
        const secondarySet: SubMuscleId[] = state.activeExercise ? (exSubMap?.secondary ?? []) : [];
        const siblingSet: SubMuscleId[] =
          !state.activeExercise && state.selectedSubMuscle && state.selectedMuscle
            ? MUSCLE_TO_SUBS[state.selectedMuscle].filter((s) => s !== state.selectedSubMuscle)
            : [];
        const contraction = targetPose.contraction;

        for (const id of ALL_SUB_MUSCLE_IDS) {
          const mat = rig.muscleMaterials[id];
          const hl = rig.highlightUniforms[id];
          const isPrimary = primarySet.includes(id);
          const isSecondary = !isPrimary && secondarySet.includes(id);
          const isSibling = !isPrimary && !isSecondary && siblingSet.includes(id);
          const isHovered = state.hoveredSubMuscle === id;

          let targetAmt = 0;
          let targetEmInt = 0;

          if (isPrimary) {
            _colorTarget.copy(isHovered ? _hoverColor : _primaryColor);
            _emissiveTarget.copy(_primaryEm);
            targetAmt = 1;
            targetEmInt = state.activeExercise ? 0.1 + contraction * 0.35 : 0.08;
          } else if (isSecondary) {
            _colorTarget.copy(_secondaryColor);
            _emissiveTarget.copy(_secondaryEm);
            targetAmt = isHovered ? 0.95 : 0.72;
            targetEmInt = 0.04 + contraction * 0.12;
          } else if (isHovered) {
            _colorTarget.copy(_hoverColor);
            _emissiveTarget.copy(_blackEm);
            targetAmt = 0.78;
          } else if (isSibling) {
            // Pale rose cue showing sibling heads belonging to the same parent muscle group
            _colorTarget.copy(_siblingColor);
            _emissiveTarget.copy(_blackEm);
            targetAmt = 0.16;
          } else {
            _emissiveTarget.copy(_blackEm);
          }

          const k = Math.min(1, delta * 9);
          if (targetAmt > 0) hl.uHlColor.value.lerp(_colorTarget, k);
          hl.uHlAmt.value = THREE.MathUtils.damp(hl.uHlAmt.value, targetAmt, 9, delta);
          mat.emissive.lerp(_emissiveTarget, k);
          mat.emissiveIntensity = THREE.MathUtils.damp(
            mat.emissiveIntensity,
            targetEmInt,
            9,
            delta,
          );
        }

        // Position localized lime bounce point light near active sub-muscle
        if (primarySet.length > 0) {
          rig.muscleAnchors[primarySet[0]].getWorldPosition(_projVec);
          accentLight.position.copy(_projVec);
          accentLight.intensity = THREE.MathUtils.damp(
            accentLight.intensity,
            0.07 * (0.7 + targetPose.contraction * 0.5),
            6,
            delta,
          );
        } else {
          accentLight.intensity = THREE.MathUtils.damp(accentLight.intensity, 0, 6, delta);
        }
      }

      // 5. Smooth camera preset transitions & drawer offset centering
      const isDesktop = container.clientWidth >= 1024;
      const drawerShiftX = state.drawerOpen && isDesktop ? 0.44 : 0;
      // On mobile/tablet with the bottom sheet open, lower target.y slightly so the figure lifts above the sheet
      const mobileSheetShiftY = state.drawerOpen && !isDesktop ? -0.34 : 0;
      const distScale = !isDesktop && container.clientWidth / Math.max(1, container.clientHeight) < 0.72 ? 1.12 : 1;

      if (camTransitionRef.current.active) {
        const t = camTransitionRef.current;
        const sinP = Math.sin(t.polar);
        const effDist = t.distance * distScale;
        _desiredTarget.set(drawerShiftX, Math.max(0.35, t.targetY + mobileSheetShiftY), 0);
        _desiredCamPos.set(
          _desiredTarget.x + effDist * sinP * Math.sin(t.azimuth),
          _desiredTarget.y + effDist * Math.cos(t.polar),
          _desiredTarget.z + effDist * sinP * Math.cos(t.azimuth),
        );
        camera.position.lerp(_desiredCamPos, Math.min(1, delta * 5.2));
        controls.target.lerp(_desiredTarget, Math.min(1, delta * 5.8));

        if (
          camera.position.distanceTo(_desiredCamPos) < 0.015 &&
          controls.target.distanceTo(_desiredTarget) < 0.01
        ) {
          camTransitionRef.current.active = false;
        }
      } else if (Math.abs(controls.target.x - drawerShiftX) > 0.005) {
        const dx =
          THREE.MathUtils.damp(controls.target.x, drawerShiftX, 5.5, delta) - controls.target.x;
        controls.target.x += dx;
        camera.position.x += dx;
      }

      controls.update();

      // 6. Floating 3D projected anatomy label (kept cleanly inside viewport bounds!)
      const labelEl = labelRef.current;
      const hoveredSub = state.hoveredSubMuscle;
      const fallbackSub =
        !state.activeExercise
          ? (state.selectedSubMuscle ??
              (state.selectedMuscle ? MUSCLE_TO_SUBS[state.selectedMuscle][0] : null))
          : null;
      const labelFocus = hoveredSub ?? fallbackSub;
      if (rig && labelEl && labelTextRef.current && labelSubRef.current) {
        if (labelFocus) {
          const isWholeParent = !hoveredSub && !state.selectedSubMuscle && state.selectedMuscle;
          const subInfo = SUB_MUSCLES[labelFocus];
          const parentInfo = isWholeParent ? MUSCLES[state.selectedMuscle!] : null;
          rig.muscleAnchors[labelFocus].getWorldPosition(_projVec);
          _projVec.project(camera);

          const isVisible = _projVec.z >= -1 && _projVec.z <= 1;
          if (isVisible) {
            const w = container.clientWidth;
            const h = container.clientHeight;
            const sx = (_projVec.x * 0.5 + 0.5) * w;
            const sy = (-_projVec.y * 0.5 + 0.5) * h;
            const labelMaxW = isDesktop ? 190 : 156;
            const minX = 14;
            const rightLimit = state.drawerOpen && isDesktop
              ? Math.max(minX, w - 455)
              : Math.max(minX, w - labelMaxW - 14);
            const placeRight = sx < w * 0.48 || (!isDesktop && sx < labelMaxW + 24);
            const desiredX = placeRight ? sx + (isDesktop ? 26 : 16) : sx - (labelMaxW - 20);
            const clampedX = Math.max(minX, Math.min(rightLimit, desiredX));
            const maxY = state.drawerOpen && !isDesktop
              ? Math.max(76, h * 0.5 - 48)
              : h - 136;
            const clampedY = Math.max(72, Math.min(maxY, sy - 14));
            labelEl.style.transform = `translate3d(${clampedX.toFixed(1)}px, ${clampedY.toFixed(1)}px, 0)`;
            labelEl.style.opacity = '1';
            labelTextRef.current.textContent = (parentInfo ? parentInfo.name : subInfo.name).toUpperCase();
            labelSubRef.current.textContent = parentInfo ? parentInfo.latinName : subInfo.latinName;
          } else {
            labelEl.style.opacity = '0';
          }
        } else {
          labelEl.style.opacity = '0';
        }
      }

      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    };

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      controls.removeEventListener('start', cancelTransition);
      controls.dispose();
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
      renderer.domElement.removeEventListener('pointerup', handlePointerUp);
      renderer.domElement.removeEventListener('pointermove', handlePointerMove);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);
      equipment.dispose();
      rig?.dispose();
      textures.dispose();
      envTarget.dispose();
      floorGeo.dispose();
      floorMat.dispose();
      ringGeo.dispose();
      ringMat.dispose();
      shadowPlaneGeo.dispose();
      shadowPlaneMat.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div className="relative h-full w-full overflow-hidden">
      <div ref={mountRef} className="h-full w-full" />

      {/* Minimalist floating 3D projected anatomy label */}
      <div
        ref={labelRef}
        className="pointer-events-none fixed left-0 top-0 z-10 flex max-w-[156px] flex-col transition-opacity duration-150 sm:max-w-[190px]"
        style={{ opacity: 0, willChange: 'transform, opacity' }}
      >
        <span
          ref={labelTextRef}
          className="font-display text-xs font-semibold tracking-[0.12em] text-[#f4f6f8] [text-shadow:0_1px_3px_rgba(0,0,0,0.85),0_0_10px_rgba(0,0,0,0.45)] sm:text-sm sm:tracking-[0.14em]"
        />
        <span
          ref={labelSubRef}
          className="text-[10px] font-medium text-[#ff6a5c] [text-shadow:0_1px_3px_rgba(0,0,0,0.85)] sm:text-[11px]"
        />
      </div>

      {/* Model credit required by the CC BY-SA license (see public/models/ATTRIBUTION.md) */}
      <p className="pointer-events-none absolute bottom-[max(4px,env(safe-area-inset-bottom))] left-1/2 z-0 max-w-[92vw] -translate-x-1/2 truncate whitespace-nowrap text-[9px] text-[#7d848c] sm:text-[10px]">
        Anatomy adapted from BodyParts3D, © DBCLS,{' '}
        <a
          className="pointer-events-auto underline decoration-dotted underline-offset-2 hover:text-[#a3adb8]"
          href="https://creativecommons.org/licenses/by-sa/2.1/jp/deed.en"
          target="_blank"
          rel="noreferrer"
        >
          CC BY-SA 2.1 JP
        </a>
      </p>

      {/* Minimal loading overlay while local 177-muscle GLB initializes */}
      {isLoading && (
        <div
          className={`pointer-events-none absolute inset-0 z-20 flex items-center justify-center ${
            studioTheme === 'obsidian' ? 'bg-[#14171a]/80' : 'bg-[#e9e9e9]/60'
          }`}
        >
          <div className="flex flex-col items-center gap-3 text-center">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-[#3b82f6]/30 border-t-[#3b82f6]" />
            <p
              className={`font-display text-sm font-medium tracking-wide ${
                studioTheme === 'obsidian' ? 'text-[#e2e8f0]' : 'text-[#2a2d31]'
              }`}
            >
              Loading anatomical figure…
            </p>
          </div>
        </div>
      )}

      {loadError && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#1b1e22]/95 p-6 text-center">
          <div className="max-w-sm space-y-2">
            <p className="font-display text-lg font-semibold text-white">Model Load Failed</p>
            <p className="text-sm text-[#a3adb8]">{loadError}</p>
          </div>
        </div>
      )}

      {contextLost && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#1b1e22]/95 p-6 text-center">
          <div className="max-w-sm space-y-2">
            <p className="font-display text-lg font-semibold text-white">3D Viewport Paused</p>
            <p className="text-sm text-[#a3adb8]">
              WebGL context was temporarily interrupted. It will restore automatically once graphics memory is available.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
