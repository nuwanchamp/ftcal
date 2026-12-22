import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  Pause,
  Play,
  RotateCcw,
  Square,
} from 'lucide-react';
import { AnatomyViewport, type CameraRequest } from './components/AnatomyViewport';
import { InspectorDrawer, type DrawerTab } from './components/InspectorDrawer';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallButton } from './components/PWAInstallButton';
import { MUSCLES } from './data/calisthenicsData';
import { EXERCISE_SUB_MUSCLES, SUB_MUSCLES } from './data/subMuscles';
import type {
  CameraPreset,
  Exercise,
  MuscleId,
  RoutineItem,
  StancePreset,
  StudioTheme,
  SubMuscleId,
} from './types/anatomy';

export interface LocalWorkoutLogEntry {
  id: string;
  exerciseId: string;
  setsCompleted: number;
  repsCompleted: string;
  createdAtMs: number;
}

const STORAGE_KEY = 'vecta_form_routine_v1';
const LOGS_STORAGE_KEY = 'vecta_form_workout_logs_v1';

const CAMERA_PRESETS: Record<
  CameraPreset,
  { label: string; azimuth: number; polar: number; distance: number; targetY: number }
> = {
  hero: { label: 'Hero', azimuth: 0.14, polar: 1.46, distance: 3.45, targetY: 0.96 },
  front: { label: 'Front', azimuth: 0, polar: 1.48, distance: 3.4, targetY: 0.96 },
  back: { label: 'Back', azimuth: Math.PI, polar: 1.46, distance: 3.4, targetY: 0.96 },
  side: { label: 'Side', azimuth: Math.PI / 2, polar: 1.46, distance: 3.4, targetY: 0.96 },
};

function loadInitialRoutine(): RoutineItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function loadInitialLogs(): LocalWorkoutLogEntry[] {
  try {
    const raw = localStorage.getItem(LOGS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default function App() {
  const [selectedMuscle, setSelectedMuscle] = useState<MuscleId | null>('chest');
  const [selectedSubMuscle, setSelectedSubMuscle] = useState<SubMuscleId | null>('chest_upper');
  const [hoveredSubMuscle, setHoveredSubMuscle] = useState<SubMuscleId | null>(null);
  const [activeExercise, setActiveExercise] = useState<Exercise | null>(null);
  const [stance, setStance] = useState<StancePreset>('neutral');
  const [studioTheme, setStudioTheme] = useState<StudioTheme>('obsidian');
  const onLightBackdrop = studioTheme === 'studio';
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('hero');
  const [cameraRequest, setCameraRequest] = useState<CameraRequest | null>(null);

  const [drawerOpen, setDrawerOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('atlas');
  const [dockCollapsed, setDockCollapsed] = useState(false);

  const [isPlaying, setIsPlaying] = useState(true);
  const [speed, setSpeed] = useState<number>(1);
  const [phase, setPhase] = useState<number>(0);
  const [scrubPhase, setScrubPhase] = useState<number | null>(null);

  const [routine, setRoutine] = useState<RoutineItem[]>(loadInitialRoutine);
  const [workoutLogs, setWorkoutLogs] = useState<LocalWorkoutLogEntry[]>(loadInitialLogs);
  const camReqCounter = useRef(0);

  // Persist routine & workout logs locally (no Firestore database required)
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(routine));
    } catch {
      // Ignore storage quota errors
    }
  }, [routine]);

  useEffect(() => {
    try {
      localStorage.setItem(LOGS_STORAGE_KEY, JSON.stringify(workoutLogs));
    } catch {
      // Ignore storage quota errors
    }
  }, [workoutLogs]);

  const sendCamera = useCallback(
    (azimuth: number, polar: number, distance: number, targetY: number) => {
      camReqCounter.current += 1;
      setCameraRequest({
        id: camReqCounter.current,
        azimuth,
        polar,
        distance,
        targetY,
      });
    },
    [],
  );

  const applyCameraPreset = useCallback(
    (preset: CameraPreset) => {
      setCameraPreset(preset);
      const p = CAMERA_PRESETS[preset];
      sendCamera(p.azimuth, p.polar, p.distance, p.targetY);
    },
    [sendCamera],
  );

  const handleSelectMuscle = useCallback(
    (muscleId: MuscleId | null) => {
      setSelectedMuscle(muscleId);
      setSelectedSubMuscle(null);
      setActiveExercise(null);
      setDrawerTab('atlas');
      setDrawerOpen(true);
      if (muscleId) {
        const info = MUSCLES[muscleId];
        sendCamera(info.focusAzimuth, 1.44, 2.75, Math.max(0.68, info.focusY * 0.92));
      }
    },
    [sendCamera],
  );

  const handleSelectSubMuscle = useCallback(
    (subId: SubMuscleId | null) => {
      setSelectedSubMuscle(subId);
      setSelectedMuscle(subId ? SUB_MUSCLES[subId].parentId : null);
      setActiveExercise(null);
      setDrawerTab('atlas');
      setDrawerOpen(true);
      if (subId) {
        const info = SUB_MUSCLES[subId];
        sendCamera(info.focusAzimuth, 1.44, 2.65, Math.max(0.68, info.focusY * 0.94));
      }
    },
    [sendCamera],
  );

  const handlePlayExercise = useCallback(
    (exercise: Exercise) => {
      setActiveExercise(exercise);
      setSelectedMuscle(exercise.primaryMuscles[0] ?? null);
      setSelectedSubMuscle(EXERCISE_SUB_MUSCLES[exercise.id]?.primary[0] ?? null);
      setIsPlaying(true);
      setScrubPhase(null);
      setPhase(0);
      setDrawerTab('atlas');
      // On mobile/tablet, collapse the bottom sheet so the animated exercise and playback dock stay unobstructed
      if (typeof window !== 'undefined' && window.innerWidth < 1024) {
        setDrawerOpen(false);
        setDockCollapsed(false);
      } else {
        setDrawerOpen(true);
      }

      const azimuth =
        exercise.cameraView === 'front'
          ? 0.08
          : exercise.cameraView === 'back'
            ? Math.PI - 0.14
            : exercise.cameraView === 'side'
              ? 1.48
              : 0.72;
      sendCamera(azimuth, 1.34, exercise.cameraDistance, exercise.cameraY);
    },
    [sendCamera],
  );

  const handleStopExercise = useCallback(() => {
    setActiveExercise(null);
    setScrubPhase(null);
    setIsPlaying(true);
    applyCameraPreset('hero');
  }, [applyCameraPreset]);

  const handleResetView = useCallback(() => {
    if (activeExercise) {
      const azimuth =
        activeExercise.cameraView === 'front'
          ? 0.08
          : activeExercise.cameraView === 'back'
            ? Math.PI - 0.14
            : activeExercise.cameraView === 'side'
              ? 1.48
              : 0.72;
      sendCamera(azimuth, 1.34, activeExercise.cameraDistance, activeExercise.cameraY);
    } else {
      applyCameraPreset('hero');
    }
  }, [activeExercise, applyCameraPreset, sendCamera]);

  const handleAddToRoutine = useCallback((exercise: Exercise) => {
    setRoutine((prev) => {
      if (prev.some((item) => item.exerciseId === exercise.id)) return prev;
      return [
        ...prev,
        {
          exerciseId: exercise.id,
          sets: parseInt(exercise.sets, 10) || 3,
          reps: exercise.reps,
        },
      ];
    });
  }, []);

  const handleRemoveFromRoutine = useCallback((exerciseId: string) => {
    setRoutine((prev) => prev.filter((item) => item.exerciseId !== exerciseId));
  }, []);

  const handleUpdateRoutineItem = useCallback(
    (exerciseId: string, sets: number, reps: string) => {
      setRoutine((prev) =>
        prev.map((item) =>
          item.exerciseId === exerciseId ? { ...item, sets, reps } : item,
        ),
      );
    },
    [],
  );

  const handleLoadPresetRoutine = useCallback((items: RoutineItem[]) => {
    setRoutine(items);
  }, []);

  const handleLogWorkout = useCallback(
    (exerciseId: string, setsCompleted: number, repsCompleted: string) => {
      const entry: LocalWorkoutLogEntry = {
        id: `${exerciseId}-${Date.now()}`,
        exerciseId,
        setsCompleted,
        repsCompleted,
        createdAtMs: Date.now(),
      };
      setWorkoutLogs((prev) => [entry, ...prev].slice(0, 25));
    },
    [],
  );

  const handleDeleteLog = useCallback((logId: string) => {
    setWorkoutLogs((prev) => prev.filter((l) => l.id !== logId));
  }, []);

  const handleThemeChange = useCallback((nextTheme: StudioTheme) => {
    setStudioTheme(nextTheme);
  }, []);

  const handleStanceChange = useCallback((nextStance: StancePreset) => {
    setStance(nextStance);
  }, []);

  const handleNavClick = useCallback((nextTab: DrawerTab) => {
    setDrawerTab(nextTab);
    setDrawerOpen(true);
  }, []);

  // Keyboard shortcuts: H hides/shows controls, Space toggles animation play/pause
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'h' || e.key === 'H') {
        setDockCollapsed((prev) => !prev);
      } else if (e.code === 'Space' && activeExercise) {
        e.preventDefault();
        setScrubPhase(null);
        setIsPlaying((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeExercise]);

  const activeMuscleLabel = activeExercise
    ? `${activeExercise.name} · ${(EXERCISE_SUB_MUSCLES[activeExercise.id]?.primary ?? []).map((s) => SUB_MUSCLES[s].name).join(', ')}`
    : selectedSubMuscle
      ? `Click any sub-muscle · ${SUB_MUSCLES[selectedSubMuscle].name} active`
      : selectedMuscle
        ? `Click any muscle to inspect · ${MUSCLES[selectedMuscle].name} active`
        : 'Click any muscle to inspect exercises';

  return (
    <div className="relative h-[100dvh] w-screen overflow-hidden bg-[#14171a]">
      {/* Full-viewport 3D WebGL Anatomy Canvas */}
      <AnatomyViewport
        selectedMuscle={selectedMuscle}
        selectedSubMuscle={selectedSubMuscle}
        hoveredSubMuscle={hoveredSubMuscle}
        activeExercise={activeExercise}
        stance={stance}
        studioTheme={studioTheme}
        isPlaying={isPlaying}
        speed={speed}
        scrubPhase={scrubPhase}
        drawerOpen={drawerOpen}
        cameraRequest={cameraRequest}
        cameraPreset={cameraPreset}
        onSelectSubMuscle={handleSelectSubMuscle}
        onHoverSubMuscle={setHoveredSubMuscle}
        onPhaseChange={setPhase}
      />

      {/* Minimal 3-Zone Top Bar (safe-area aware, uncrowded on 360px phones) */}
      <header className="pointer-events-none fixed left-0 right-0 top-0 z-30 flex items-center justify-between gap-2 px-3 pb-2 pt-[max(10px,env(safe-area-inset-top))] sm:h-14 sm:gap-6 sm:px-5 sm:py-0">
        <button
          type="button"
          onClick={() => {
            setActiveExercise(null);
            applyCameraPreset('hero');
          }}
          className={`pointer-events-auto whitespace-nowrap shrink-0 font-display text-sm font-semibold tracking-tight transition-opacity hover:opacity-85 sm:text-lg ${
            onLightBackdrop ? 'text-[#1c1f23]' : 'text-white drop-shadow-[0_1px_6px_rgba(0,0,0,0.5)]'
          }`}
        >
          <span className="sm:hidden">Vecta</span>
          <span className="hidden sm:inline">Vecta Form</span>
        </button>

        <nav className="pointer-events-auto flex items-center gap-3 text-xs font-medium sm:gap-6 sm:text-sm">
          {(
            [
              { id: 'atlas', label: 'Atlas' },
              { id: 'exercises', label: 'Exercises' },
              { id: 'routine', label: `Routine${routine.length > 0 ? ` (${routine.length})` : ''}` },
            ] as const
          ).map((item) => {
            const isActive = drawerOpen && drawerTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                className={`whitespace-nowrap shrink-0 py-1 transition-colors ${
                  onLightBackdrop
                    ? isActive
                      ? 'border-b-2 border-[#2563eb] text-[#1c1f23]'
                      : 'border-b-2 border-transparent text-[#5b626b] hover:text-[#1c1f23]'
                    : isActive
                      ? 'border-b-2 border-[#3b82f6] text-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.45)]'
                      : 'border-b-2 border-transparent text-[#dce2e8] drop-shadow-[0_1px_4px_rgba(0,0,0,0.45)] hover:text-white'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="pointer-events-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
          <PWAInstallButton onLightBackdrop={onLightBackdrop} />

          <button
            type="button"
            onClick={handleResetView}
            aria-label="Reset camera view"
            className="flex h-8 w-8 whitespace-nowrap shrink-0 items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-[#14171b]/88 text-xs font-medium text-white transition-colors hover:border-[#3b82f6]/70 hover:text-[#60a5fa] sm:h-auto sm:w-auto sm:px-3.5 sm:py-2"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Reset View</span>
          </button>
        </div>
      </header>

      <OfflineIndicator />

      {/* Quiet bottom-left context hint on desktop (hidden when dock collapsed or drawer covers) */}
      {!dockCollapsed && (
        <div
          className={`pointer-events-none fixed left-5 top-16 z-10 hidden text-xs md:block ${
            onLightBackdrop ? 'text-[#4a5058]' : 'text-white/75 drop-shadow-[0_1px_4px_rgba(0,0,0,0.55)]'
          }`}
        >
          {activeMuscleLabel}
        </div>
      )}

      {/* Collapsible Right Inspector Drawer */}
      <InspectorDrawer
        open={drawerOpen}
        tab={drawerTab}
        selectedMuscle={selectedMuscle}
        selectedSubMuscle={selectedSubMuscle}
        activeExercise={activeExercise}
        routine={routine}
        onClose={() => setDrawerOpen(false)}
        onSelectMuscle={handleSelectMuscle}
        onSelectSubMuscle={handleSelectSubMuscle}
        onPlayExercise={handlePlayExercise}
        onStopExercise={handleStopExercise}
        onAddToRoutine={handleAddToRoutine}
        onRemoveFromRoutine={handleRemoveFromRoutine}
        onUpdateRoutineItem={handleUpdateRoutineItem}
        onLoadPresetRoutine={handleLoadPresetRoutine}
        workoutLogs={workoutLogs}
        onLogWorkout={handleLogWorkout}
        onDeleteLog={handleDeleteLog}
      />

      {/* Unified Collapsible Bottom Control Dock (Zero backdrop-filter over WebGL) */}
      <div
        className={`pointer-events-none fixed bottom-[max(22px,calc(env(safe-area-inset-bottom)+18px))] left-0 right-0 z-20 justify-center px-2.5 ${
          drawerOpen ? 'hidden lg:flex lg:right-[372px]' : 'flex'
        }`}
      >
        <div className="pointer-events-auto flex max-w-full flex-col items-center">
          <button
            type="button"
            onClick={() => setDockCollapsed((v) => !v)}
            className={`flex items-center gap-1 border border-white/10 bg-[#14171b]/92 px-3 py-1 text-[11px] font-medium text-[#b5bec8] transition-colors hover:text-white ${
              dockCollapsed ? 'rounded-lg' : 'mb-1.5 rounded-t-lg border-b-0'
            }`}
          >
            {dockCollapsed ? (
              <>
                <ChevronUp className="h-3.5 w-3.5" />
                Show Controls
              </>
            ) : (
              <>
                <ChevronDown className="h-3.5 w-3.5" />
                Hide Controls
              </>
            )}
          </button>

          <div
            className={`${
              dockCollapsed ? 'hidden' : 'flex'
            } max-w-full flex-wrap items-center justify-center gap-1.5 rounded-2xl border border-white/12 bg-[#14171b]/94 px-2.5 py-2 shadow-2xl sm:gap-2 sm:px-3`}
          >
          {/* Active Exercise Playback Controls */}
          {activeExercise && (
            <>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setScrubPhase(null);
                    setIsPlaying((p) => !p);
                  }}
                  aria-label={isPlaying ? 'Pause animation' : 'Play animation'}
                  className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#2563eb] text-white transition-colors hover:bg-[#3b82f6] sm:h-8 sm:w-8"
                >
                  {isPlaying ? (
                    <Pause className="h-4 w-4 fill-current sm:h-3.5 sm:w-3.5" />
                  ) : (
                    <Play className="h-4 w-4 fill-current sm:h-3.5 sm:w-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleStopExercise}
                  aria-label="Stop exercise demo"
                  className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/8 text-[#c7cfd8] transition-colors hover:bg-white/16 hover:text-white sm:h-8 sm:w-8"
                >
                  <Square className="h-3.5 w-3.5 fill-current sm:h-3 sm:w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDrawerTab('atlas');
                    setDrawerOpen(true);
                  }}
                  aria-label="Open exercise form guide"
                  className="flex h-9 items-center gap-1 rounded-lg bg-white/8 px-2.5 text-xs font-medium text-[#60a5fa] transition-colors hover:bg-white/16 lg:hidden"
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  Guide
                </button>
              </div>

              {/* Rep Scrubber */}
              <div className="flex shrink-0 items-center gap-2 px-1">
                <span className="font-mono text-[11px] tabular-nums text-[#8b96a3]">
                  Rep
                </span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={scrubPhase !== null ? scrubPhase : phase}
                  onMouseDown={() => setIsPlaying(false)}
                  onTouchStart={() => setIsPlaying(false)}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setPhase(val);
                    setScrubPhase(val);
                  }}
                  onMouseUp={() => setScrubPhase(null)}
                  onTouchEnd={() => setScrubPhase(null)}
                  className="vf-slider w-24 sm:w-32"
                  aria-label="Scrub exercise repetition phase"
                />
              </div>

              {/* Speed Switch */}
              <div className="flex shrink-0 items-center rounded-lg bg-white/6 p-0.5 text-[11px]">
                {[0.5, 1, 1.5].map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => setSpeed(spd)}
                    className={`rounded-md px-2 py-1.5 font-mono tabular-nums transition-colors sm:py-1 ${
                      speed === spd
                        ? 'bg-white/18 font-semibold text-[#60a5fa]'
                        : 'text-[#9aa5b1] hover:text-white'
                    }`}
                  >
                    {spd}×
                  </button>
                ))}
              </div>

              <div className="hidden h-5 w-px shrink-0 bg-white/12 sm:block" />
            </>
          )}

          {/* Camera View Presets */}
          <div className="flex shrink-0 items-center rounded-lg bg-white/6 p-0.5 text-xs">
            {(['hero', 'front', 'back', 'side'] as const).map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => applyCameraPreset(preset)}
                className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1.5 transition-colors sm:py-1 ${
                  cameraPreset === preset && !activeExercise
                    ? 'bg-white/18 font-medium text-white'
                    : 'text-[#9aa5b1] hover:text-white'
                }`}
              >
                {CAMERA_PRESETS[preset].label}
              </button>
            ))}
          </div>

          {/* Stance Preset (Flex vs Neutral) when not in an active exercise */}
          {!activeExercise && (
            <>
              <div className="hidden h-5 w-px shrink-0 bg-white/12 sm:block" />
              <div className="flex shrink-0 items-center rounded-lg bg-white/6 p-0.5 text-xs">
                {(['flex', 'neutral'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => handleStanceChange(s)}
                    className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1.5 capitalize transition-colors sm:py-1 ${
                      stance === s
                        ? 'bg-[#2563eb] font-medium text-white'
                        : 'text-[#9aa5b1] hover:text-white'
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </>
          )}

          <div className="hidden h-5 w-px shrink-0 bg-white/12 sm:block" />

          {/* Studio Backdrop Mood Toggle */}
          <div className="flex shrink-0 items-center rounded-lg bg-white/6 p-0.5 text-xs">
            {(['studio', 'obsidian'] as const).map((theme) => (
              <button
                key={theme}
                type="button"
                onClick={() => handleThemeChange(theme)}
                className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1.5 capitalize transition-colors sm:py-1 ${
                  studioTheme === theme
                    ? 'bg-white/18 font-medium text-white'
                    : 'text-[#9aa5b1] hover:text-white'
                }`}
              >
                {theme}
              </button>
            ))}
          </div>
          </div>
        </div>
      </div>
    </div>
  );
}
