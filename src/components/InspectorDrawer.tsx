import { useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Dumbbell,
  History,
  Play,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  EXERCISES,
  getExercisesForMuscle,
  MUSCLES,
} from '../data/calisthenicsData';
import {
  EXERCISE_SUB_MUSCLES,
  getExercisesForSubMuscle,
  MUSCLE_FAMILY_GROUPS,
  MUSCLE_TO_SUBS,
  SUB_MUSCLES,
} from '../data/subMuscles';
import type {
  BodyRegion,
  Difficulty,
  EquipmentType,
  Exercise,
  MuscleId,
  RoutineItem,
  SubMuscleId,
} from '../types/anatomy';

export type DrawerTab = 'atlas' | 'exercises' | 'routine';

export interface DrawerWorkoutLog {
  id: string;
  exerciseId: string;
  setsCompleted: number;
  repsCompleted: string;
  createdAtMs: number;
}

interface InspectorDrawerProps {
  open: boolean;
  tab: DrawerTab;
  selectedMuscle: MuscleId | null;
  selectedSubMuscle: SubMuscleId | null;
  activeExercise: Exercise | null;
  routine: RoutineItem[];
  onClose: () => void;
  onSelectMuscle: (muscle: MuscleId) => void;
  onSelectSubMuscle: (subId: SubMuscleId) => void;
  onPlayExercise: (exercise: Exercise) => void;
  onStopExercise: () => void;
  onAddToRoutine: (exercise: Exercise) => void;
  onRemoveFromRoutine: (exerciseId: string) => void;
  onUpdateRoutineItem: (exerciseId: string, sets: number, reps: string) => void;
  onLoadPresetRoutine: (items: RoutineItem[]) => void;
  workoutLogs?: DrawerWorkoutLog[];
  onLogWorkout?: (exerciseId: string, sets: number, reps: string) => void;
  onDeleteLog?: (logId: string) => void;
}

const EQUIPMENT_LABELS: Record<EquipmentType, string> = {
  none: 'Bodyweight',
  floor: 'Floor Mat',
  pullupBar: 'Pull-Up Bar',
  dipBars: 'Dip Bars',
  lowBar: 'Row Bar',
};

const STARTER_ROUTINES: Array<{ name: string; focus: string; items: RoutineItem[] }> = [
  {
    name: 'Full-Body Foundation',
    focus: 'Beginner · 5 moves',
    items: [
      { exerciseId: 'pushup', sets: 3, reps: '12–15' },
      { exerciseId: 'australian-row', sets: 3, reps: '10–12' },
      { exerciseId: 'squat', sets: 4, reps: '15–20' },
      { exerciseId: 'plank', sets: 3, reps: '45s' },
      { exerciseId: 'glute-bridge', sets: 3, reps: '15' },
    ],
  },
  {
    name: 'Push & Pull Power',
    focus: 'Intermediate · 5 moves',
    items: [
      { exerciseId: 'pullup', sets: 4, reps: '6–8' },
      { exerciseId: 'dip', sets: 4, reps: '8–10' },
      { exerciseId: 'pike-pushup', sets: 3, reps: '8–12' },
      { exerciseId: 'chinup', sets: 3, reps: '8–10' },
      { exerciseId: 'diamond-pushup', sets: 3, reps: '10–14' },
    ],
  },
  {
    name: 'Core & Static Skill',
    focus: 'Advanced · 4 moves',
    items: [
      { exerciseId: 'handstand-hold', sets: 4, reps: '25s' },
      { exerciseId: 'l-sit', sets: 4, reps: '15s' },
      { exerciseId: 'hanging-leg-raise', sets: 3, reps: '10–12' },
      { exerciseId: 'muscle-up', sets: 3, reps: '3–5' },
    ],
  },
];

export function InspectorDrawer({
  open,
  tab,
  selectedMuscle,
  selectedSubMuscle,
  activeExercise,
  routine,
  onClose,
  onSelectMuscle,
  onSelectSubMuscle,
  onPlayExercise,
  onStopExercise,
  onAddToRoutine,
  onRemoveFromRoutine,
  onUpdateRoutineItem,
  onLoadPresetRoutine,
  workoutLogs = [],
  onLogWorkout,
  onDeleteLog,
}: InspectorDrawerProps) {
  const [regionFilter, setRegionFilter] = useState<'all' | BodyRegion>('all');
  const [expandedFamilies, setExpandedFamilies] = useState<Set<string>>(
    () => new Set(['chest', 'delts', 'abs', 'quads']),
  );
  const [query, setQuery] = useState('');
  const [diffFilter, setDiffFilter] = useState<'All' | Difficulty>('All');
  const [eqFilter, setEqFilter] = useState<'all' | EquipmentType>('all');
  const [sheetExpanded, setSheetExpanded] = useState(false);
  const dragStartYRef = useRef<number | null>(null);

  const handleSheetTouchStart = (e: React.TouchEvent) => {
    dragStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleSheetTouchEnd = (e: React.TouchEvent) => {
    const startY = dragStartYRef.current;
    dragStartYRef.current = null;
    if (startY === null) return;
    const endY = e.changedTouches[0]?.clientY ?? startY;
    const deltaY = endY - startY;
    if (deltaY < -44) {
      setSheetExpanded(true);
    } else if (deltaY > 48) {
      if (sheetExpanded) setSheetExpanded(false);
      else onClose();
    }
  };

  const routineIds = useMemo(() => new Set(routine.map((r) => r.exerciseId)), [routine]);

  const subInfo = selectedSubMuscle ? SUB_MUSCLES[selectedSubMuscle] : null;
  const muscleInfo = selectedMuscle ? MUSCLES[selectedMuscle] : null;
  const siblingSubs = selectedMuscle ? MUSCLE_TO_SUBS[selectedMuscle] : [];

  const muscleExercises = useMemo(() => {
    if (selectedSubMuscle) return getExercisesForSubMuscle(selectedSubMuscle);
    if (selectedMuscle) return getExercisesForMuscle(selectedMuscle);
    return { primary: [], secondary: [] };
  }, [selectedMuscle, selectedSubMuscle]);

  const filteredExercises = useMemo(() => {
    const q = query.trim().toLowerCase();
    return EXERCISES.filter((ex) => {
      if (diffFilter !== 'All' && ex.difficulty !== diffFilter) return false;
      if (eqFilter !== 'all' && ex.equipment !== eqFilter) return false;
      if (!q) return true;
      const matchesName = ex.name.toLowerCase().includes(q);
      const matchesMuscle = [...ex.primaryMuscles, ...ex.secondaryMuscles].some((m) =>
        MUSCLES[m].name.toLowerCase().includes(q),
      );
      const subMap = EXERCISE_SUB_MUSCLES[ex.id];
      const matchesSub = subMap
        ? [...subMap.primary, ...subMap.secondary].some((s) =>
            SUB_MUSCLES[s].name.toLowerCase().includes(q),
          )
        : false;
      return matchesName || matchesMuscle || matchesSub;
    });
  }, [query, diffFilter, eqFilter]);

  const filteredFamilies = useMemo(
    () => MUSCLE_FAMILY_GROUPS.filter((g) => regionFilter === 'all' || g.region === regionFilter),
    [regionFilter],
  );

  const toggleFamily = (id: string) => {
    setExpandedFamilies((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (!open) return null;

  return (
    <aside
      aria-label="Anatomy and Exercise Inspector"
      className={`fixed bottom-0 left-0 right-0 z-30 flex w-full flex-col rounded-t-2xl border-t border-white/12 bg-[#14171b]/96 text-[#f2f4f7] shadow-2xl transition-[max-height,height] duration-200 lg:bottom-4 lg:left-auto lg:right-4 lg:top-16 lg:h-auto lg:max-h-none lg:w-[356px] lg:rounded-2xl lg:border ${
        sheetExpanded ? 'h-[82dvh] max-h-[82dvh]' : 'max-h-[48dvh]'
      }`}
    >
      {/* Mobile swipe handle */}
      <div
        onTouchStart={handleSheetTouchStart}
        onTouchEnd={handleSheetTouchEnd}
        onClick={() => setSheetExpanded((v) => !v)}
        className="flex shrink-0 cursor-pointer items-center justify-center pt-2 pb-1 lg:hidden"
        aria-hidden="true"
      >
        <div className="h-1 w-10 rounded-full bg-white/25" />
      </div>

      {/* Header row */}
      <div
        onTouchStart={handleSheetTouchStart}
        onTouchEnd={handleSheetTouchEnd}
        className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 px-4 py-2.5 lg:px-5 lg:py-3.5"
      >
        <h2 className="truncate font-display text-base font-semibold tracking-tight text-[#f2f4f7]">
          {tab === 'atlas'
            ? activeExercise
              ? activeExercise.name
              : subInfo
                ? subInfo.name
                : muscleInfo
                  ? muscleInfo.name
                  : 'Muscle Atlas'
            : tab === 'exercises'
              ? 'Calisthenics Library'
              : `Workout Routine (${routine.length})`}
        </h2>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setSheetExpanded((v) => !v)}
            aria-label={sheetExpanded ? 'Collapse panel' : 'Expand panel'}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#9aa5b1] transition-colors hover:bg-white/10 hover:text-white lg:hidden"
          >
            {sheetExpanded ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <ChevronUp className="h-4 w-4" />
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              setSheetExpanded(false);
              onClose();
            }}
            aria-label="Close panel"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#9aa5b1] transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3b82f6]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Scrollable body */}
      <div className="vf-scroll flex-1 overflow-y-auto px-4 py-3.5 pb-[max(18px,env(safe-area-inset-bottom))] lg:px-5 lg:py-4 lg:pb-4">
        {/* === ATLAS TAB === */}
        {tab === 'atlas' && (
          <div className="space-y-5">
            {/* Active Exercise Form Guide when playing an animation */}
            {activeExercise && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#a3adb8]">
                  <span>
                    {activeExercise.difficulty}
                    <span className="mx-1.5 opacity-50">·</span>
                    {EQUIPMENT_LABELS[activeExercise.equipment]}
                  </span>
                  <button
                    type="button"
                    onClick={onStopExercise}
                    className="font-medium text-[#60a5fa] transition-opacity hover:opacity-80"
                  >
                    Exit demo
                  </button>
                </div>

                {/* Prescription strip (tabular monospace numerals) */}
                <div className="grid grid-cols-3 divide-x divide-white/10 rounded-xl border border-white/10 bg-[#1c2026]">
                  <div className="px-3 py-2.5">
                    <div className="text-[11px] text-[#8b96a3]">Sets</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-white">
                      {activeExercise.sets}
                    </div>
                  </div>
                  <div className="px-3 py-2.5">
                    <div className="text-[11px] text-[#8b96a3]">Reps / Time</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-white">
                      {activeExercise.reps}
                    </div>
                  </div>
                  <div className="px-3 py-2.5">
                    <div className="text-[11px] text-[#8b96a3]">Tempo</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[#60a5fa]">
                      {activeExercise.tempo}
                    </div>
                  </div>
                </div>

                <p className="text-[13px] leading-relaxed text-[#cfd6de]">
                  {activeExercise.description}
                </p>

                {/* Primary & Secondary fine-grained sub-muscle links */}
                <div className="space-y-2 border-t border-white/10 pt-3.5">
                  <div className="text-[11px] font-medium text-[#8b96a3]">Target heads</div>
                  <div className="flex flex-wrap gap-x-3 gap-y-1.5 text-xs">
                    {(EXERCISE_SUB_MUSCLES[activeExercise.id]?.primary ?? []).map((id) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          onStopExercise();
                          onSelectSubMuscle(id);
                        }}
                        className="font-medium text-[#60a5fa] underline-offset-4 hover:underline"
                      >
                        {SUB_MUSCLES[id].name} (Primary)
                      </button>
                    ))}
                    {(EXERCISE_SUB_MUSCLES[activeExercise.id]?.secondary ?? []).map((id) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          onStopExercise();
                          onSelectSubMuscle(id);
                        }}
                        className="text-[#a3adb8] underline-offset-4 hover:text-white hover:underline"
                      >
                        {SUB_MUSCLES[id].name}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Form cues */}
                <div className="space-y-2 border-t border-white/10 pt-3.5">
                  <div className="text-[11px] font-medium text-[#8b96a3]">Execution cues</div>
                  <ol className="space-y-2 text-[13px] leading-snug text-[#d4dbe3]">
                    {activeExercise.cues.map((cue, idx) => (
                      <li key={idx} className="flex gap-2.5">
                        <span className="font-mono text-xs tabular-nums text-[#60a5fa]/85">
                          {idx + 1}.
                        </span>
                        <span>{cue}</span>
                      </li>
                    ))}
                  </ol>
                </div>

                {/* Common mistake */}
                <div className="rounded-xl border border-white/10 bg-[#1c2026] px-3.5 py-3 text-[12.5px] leading-relaxed text-[#bcc5cf]">
                  <span className="font-medium text-white">Avoid: </span>
                  {activeExercise.mistake}
                </div>

                {/* Routine action */}
                <button
                  type="button"
                  onClick={() =>
                    routineIds.has(activeExercise.id)
                      ? onRemoveFromRoutine(activeExercise.id)
                      : onAddToRoutine(activeExercise)
                  }
                  className={`flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition-colors ${
                    routineIds.has(activeExercise.id)
                      ? 'border border-white/15 bg-white/5 text-[#60a5fa] hover:bg-white/10'
                      : 'bg-[#2563eb] text-white hover:bg-[#3b82f6]'
                  }`}
                >
                  {routineIds.has(activeExercise.id) ? (
                    <>
                      <Check className="h-4 w-4" />
                      Saved in Routine
                    </>
                  ) : (
                    <>
                      <Plus className="h-4 w-4" />
                      Add to Routine
                    </>
                  )}
                </button>
              </div>
            )}

            {/* Selected Muscle / Sub-Muscle Details & Matching Exercises */}
            {!activeExercise && muscleInfo && (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <div className="text-xs text-[#60a5fa]">
                    {subInfo ? subInfo.latinName : muscleInfo.latinName}
                    {subInfo && (
                      <>
                        <span className="mx-1.5 text-[#5b6570]">·</span>
                        <span className="text-[#9aa5b1]">{muscleInfo.name}</span>
                      </>
                    )}
                  </div>
                  <p className="text-[13.5px] leading-relaxed text-[#d4dbe3]">
                    {subInfo ? subInfo.functionSummary : muscleInfo.functionSummary}
                  </p>
                  <p className="text-[12.5px] leading-relaxed text-[#9aa5b1]">
                    {subInfo ? subInfo.trainingTip : muscleInfo.trainingTip}
                  </p>
                </div>

                {/* One-tap sub-head selector (e.g. Upper | Middle | Lower | All) */}
                {siblingSubs.length > 1 && (
                  <div className="flex flex-wrap gap-1 rounded-xl bg-white/5 p-1">
                    {siblingSubs.map((sid) => {
                      const activeSub = selectedSubMuscle === sid;
                      return (
                        <button
                          key={sid}
                          type="button"
                          onClick={() => onSelectSubMuscle(sid)}
                          className={`flex-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-[11px] font-medium transition-colors ${
                            activeSub
                              ? 'bg-[#2563eb] text-white'
                              : 'text-[#a3adb8] hover:bg-white/10 hover:text-white'
                          }`}
                        >
                          {SUB_MUSCLES[sid].shortLabel}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => onSelectMuscle(muscleInfo.id)}
                      className={`whitespace-nowrap rounded-lg px-2 py-1.5 text-[11px] font-medium transition-colors ${
                        selectedSubMuscle === null
                          ? 'bg-white/20 text-white'
                          : 'text-[#8b96a3] hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      All
                    </button>
                  </div>
                )}

                {/* Primary Exercises */}
                <div className="space-y-2 border-t border-white/10 pt-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[#9aa5b1]">Primary builders</span>
                    <span className="font-mono text-[11px] tabular-nums text-[#7a8592]">
                      {muscleExercises.primary.length}
                    </span>
                  </div>
                  {muscleExercises.primary.length > 0 ? (
                    <div className="divide-y divide-white/8">
                      {muscleExercises.primary.map((ex) => (
                        <ExerciseRow
                          key={ex.id}
                          exercise={ex}
                          active={false}
                          inRoutine={routineIds.has(ex.id)}
                          onPlay={() => onPlayExercise(ex)}
                          onToggleRoutine={() =>
                            routineIds.has(ex.id)
                              ? onRemoveFromRoutine(ex.id)
                              : onAddToRoutine(ex)
                          }
                        />
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-[#7a8592]">
                      Targeted primarily as a stabilizer — see secondary builders below.
                    </p>
                  )}
                </div>

                {/* Secondary Synergists */}
                {muscleExercises.secondary.length > 0 && (
                  <div className="space-y-2 border-t border-white/10 pt-4">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-[#9aa5b1]">Secondary synergists</span>
                      <span className="font-mono text-[11px] tabular-nums text-[#7a8592]">
                        {muscleExercises.secondary.length}
                      </span>
                    </div>
                    <div className="divide-y divide-white/8">
                      {muscleExercises.secondary.slice(0, 5).map((ex) => (
                        <ExerciseRow
                          key={ex.id}
                          exercise={ex}
                          active={false}
                          inRoutine={routineIds.has(ex.id)}
                          onPlay={() => onPlayExercise(ex)}
                          onToggleRoutine={() =>
                            routineIds.has(ex.id)
                              ? onRemoveFromRoutine(ex.id)
                              : onAddToRoutine(ex)
                          }
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Collapsible Grouped Sub-Muscle Directory */}
            {!activeExercise && (
              <div className="space-y-2.5 border-t border-white/10 pt-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-[#9aa5b1]">Sub-muscles</span>
                  <div className="flex gap-1 rounded-lg bg-white/5 p-0.5 text-[11px]">
                    {(['all', 'upper', 'core', 'lower'] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setRegionFilter(r)}
                        className={`rounded-md px-2 py-0.5 capitalize transition-colors ${
                          regionFilter === r
                            ? 'bg-white/15 font-medium text-white'
                            : 'text-[#8b96a3] hover:text-white'
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  {filteredFamilies.map((fam) => {
                    const hasMultiple = fam.subIds.length > 1;
                    const isActiveFamily = selectedMuscle === fam.parentId;
                    const isExpanded =
                      hasMultiple && (expandedFamilies.has(fam.id) || isActiveFamily);

                    if (!hasMultiple) {
                      const singleId = fam.subIds[0];
                      const isSel = selectedSubMuscle === singleId || (isActiveFamily && !selectedSubMuscle);
                      return (
                        <button
                          key={fam.id}
                          type="button"
                          onClick={() => onSelectSubMuscle(singleId)}
                          className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                            isSel
                              ? 'border-[#3b82f6]/60 bg-[#3b82f6]/15 font-medium text-[#60a5fa]'
                              : 'border-white/8 bg-white/[0.03] text-[#c7cfd8] hover:border-white/20 hover:bg-white/[0.07] hover:text-white'
                          }`}
                        >
                          <span>{fam.label}</span>
                        </button>
                      );
                    }

                    return (
                      <div
                        key={fam.id}
                        className={`overflow-hidden rounded-lg border transition-colors ${
                          isActiveFamily
                            ? 'border-[#3b82f6]/35 bg-white/[0.04]'
                            : 'border-white/8 bg-white/[0.02]'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <button
                            type="button"
                            onClick={() => toggleFamily(fam.id)}
                            className="flex flex-1 items-center gap-1.5 px-2.5 py-2 text-left text-xs font-medium text-[#dde4ec] hover:text-white"
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-3.5 w-3.5 text-[#8b96a3]" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 text-[#8b96a3]" />
                            )}
                            <span>{fam.label}</span>
                            <span className="font-mono text-[10px] text-[#7a8592]">
                              {fam.subIds.length}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onSelectMuscle(fam.parentId)}
                            className={`px-2.5 py-2 text-[10px] font-medium transition-colors ${
                              isActiveFamily && selectedSubMuscle === null
                                ? 'text-[#60a5fa]'
                                : 'text-[#7a8592] hover:text-white'
                            }`}
                          >
                            All
                          </button>
                        </div>

                        {isExpanded && (
                          <div className="grid grid-cols-1 gap-1 border-t border-white/8 p-1.5">
                            {fam.subIds.map((sid) => {
                              const sInfo = SUB_MUSCLES[sid];
                              const isSel = selectedSubMuscle === sid;
                              return (
                                <button
                                  key={sid}
                                  type="button"
                                  onClick={() => onSelectSubMuscle(sid)}
                                  className={`flex items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[11.5px] transition-colors ${
                                    isSel
                                      ? 'bg-[#3b82f6]/18 font-medium text-[#60a5fa]'
                                      : 'text-[#aeb8c3] hover:bg-white/[0.06] hover:text-white'
                                  }`}
                                >
                                  <span>{sInfo.name}</span>
                                  <span className="truncate pl-2 text-[10px] text-[#737f8c]">
                                    {sInfo.latinName.split(' ')[0]}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* === EXERCISES TAB === */}
        {tab === 'exercises' && (
          <div className="space-y-4">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#7a8592]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search movement or muscle..."
                className="w-full rounded-xl border border-white/10 bg-[#1c2026] py-2.5 pl-9 pr-3 text-base text-white placeholder:text-[#6f7b87] focus:border-[#3b82f6]/70 focus:outline-none sm:py-2 sm:text-sm"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(['All', 'Beginner', 'Intermediate', 'Advanced'] as const).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setDiffFilter(lvl)}
                  className={`rounded-lg px-2.5 py-1 text-xs transition-colors ${
                    diffFilter === lvl
                      ? 'bg-[#2563eb] font-medium text-white'
                      : 'bg-white/6 text-[#a3adb8] hover:bg-white/12 hover:text-white'
                  }`}
                >
                  {lvl}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(['all', 'floor', 'pullupBar', 'dipBars', 'lowBar', 'none'] as const).map((eq) => (
                <button
                  key={eq}
                  type="button"
                  onClick={() => setEqFilter(eq)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] transition-colors ${
                    eqFilter === eq
                      ? 'bg-white/18 font-medium text-white'
                      : 'bg-white/5 text-[#8b96a3] hover:text-white'
                  }`}
                >
                  {eq === 'all' ? 'All gear' : EQUIPMENT_LABELS[eq]}
                </button>
              ))}
            </div>

            <div className="divide-y divide-white/8 border-t border-white/10 pt-1">
              {filteredExercises.map((ex) => (
                <ExerciseRow
                  key={ex.id}
                  exercise={ex}
                  active={activeExercise?.id === ex.id}
                  inRoutine={routineIds.has(ex.id)}
                  showMuscles
                  onPlay={() => onPlayExercise(ex)}
                  onToggleRoutine={() =>
                    routineIds.has(ex.id)
                      ? onRemoveFromRoutine(ex.id)
                      : onAddToRoutine(ex)
                  }
                />
              ))}
              {filteredExercises.length === 0 && (
                <p className="py-8 text-center text-sm text-[#8b96a3]">
                  No exercises match your filters.
                </p>
              )}
            </div>
          </div>
        )}

        {/* === ROUTINE TAB === */}
        {tab === 'routine' && (
          <div className="space-y-5">
            {routine.length === 0 ? (
              <div className="space-y-4">
                <div className="rounded-xl border border-white/10 bg-[#1c2026] px-4 py-5 text-center">
                  <Dumbbell className="mx-auto mb-2 h-5 w-5 text-[#8b96a3]" />
                  <p className="text-sm font-medium text-white">No exercises saved yet</p>
                  <p className="mt-1 text-xs text-[#9aa5b1]">
                    Add moves from any muscle or start with a template below.
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-medium text-[#9aa5b1]">Starter plans</div>
                  {STARTER_ROUTINES.map((tpl) => (
                    <button
                      key={tpl.name}
                      type="button"
                      onClick={() => onLoadPresetRoutine(tpl.items)}
                      className="flex w-full items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-3 text-left transition-colors hover:border-[#3b82f6]/45 hover:bg-white/[0.06]"
                    >
                      <div>
                        <div className="text-sm font-medium text-white">{tpl.name}</div>
                        <div className="text-xs text-[#9aa5b1]">{tpl.focus}</div>
                      </div>
                      <span className="text-xs font-medium text-[#60a5fa]">Load</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="divide-y divide-white/8">
                  {routine.map((item) => {
                    const ex = EXERCISES.find((e) => e.id === item.exerciseId);
                    if (!ex) return null;
                    const isPlayingEx = activeExercise?.id === ex.id;
                    return (
                      <div key={item.exerciseId} className="space-y-2 py-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={() => onPlayExercise(ex)}
                              className={`truncate text-left text-sm font-medium transition-colors ${
                                isPlayingEx
                                  ? 'text-[#60a5fa]'
                                  : 'text-white hover:text-[#60a5fa]'
                              }`}
                            >
                              {ex.name}
                            </button>
                            <div className="mt-0.5 text-[11px] text-[#8b96a3]">
                              {ex.primaryMuscles.map((m) => MUSCLES[m].name).join(', ')}
                              <span className="mx-1.5 opacity-50">·</span>
                              {EQUIPMENT_LABELS[ex.equipment]}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => onPlayExercise(ex)}
                              aria-label={`Animate ${ex.name}`}
                              className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/8 text-[#60a5fa] hover:bg-white/15"
                            >
                              <Play className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onRemoveFromRoutine(item.exerciseId)}
                              aria-label={`Remove ${ex.name}`}
                              className="flex h-7 w-7 items-center justify-center rounded-lg text-[#8b96a3] hover:bg-white/10 hover:text-white"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2.5">
                            <label className="flex items-center gap-1.5 text-[#9aa5b1]">
                              <span>Sets</span>
                              <input
                                type="number"
                                min={1}
                                max={12}
                                value={item.sets}
                                onChange={(e) =>
                                  onUpdateRoutineItem(
                                    item.exerciseId,
                                    Math.max(1, Math.min(12, Number(e.target.value) || 1)),
                                    item.reps,
                                  )
                                }
                                className="w-14 rounded-md border border-white/10 bg-[#1c2026] px-2 py-1.5 font-mono text-base tabular-nums text-white focus:border-[#3b82f6]/70 focus:outline-none sm:w-12 sm:py-1 sm:text-xs"
                              />
                            </label>
                            <label className="flex items-center gap-1.5 text-[#9aa5b1]">
                              <span>Reps</span>
                              <input
                                type="text"
                                maxLength={24}
                                value={item.reps}
                                onChange={(e) =>
                                  onUpdateRoutineItem(item.exerciseId, item.sets, e.target.value)
                                }
                                className="w-24 rounded-md border border-white/10 bg-[#1c2026] px-2 py-1.5 font-mono text-base tabular-nums text-white focus:border-[#3b82f6]/70 focus:outline-none sm:w-20 sm:py-1 sm:text-xs"
                              />
                            </label>
                          </div>

                          {onLogWorkout && (
                            <button
                              type="button"
                              onClick={() => onLogWorkout(item.exerciseId, item.sets, item.reps)}
                              className="flex shrink-0 items-center gap-1 rounded-md border border-[#3b82f6]/40 bg-[#3b82f6]/12 px-2 py-1 text-[11px] font-medium text-[#60a5fa] transition-colors hover:bg-[#2563eb] hover:text-white"
                            >
                              <Check className="h-3 w-3" />
                              Log
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="border-t border-white/10 pt-3">
                  <button
                    type="button"
                    onClick={() => onLoadPresetRoutine([])}
                    className="text-xs text-[#8b96a3] transition-colors hover:text-white"
                  >
                    Clear routine
                  </button>
                </div>
              </div>
            )}

            {/* Recent Workout Logs (stored locally on device) */}
            {workoutLogs.length > 0 && (
              <div className="space-y-2.5 border-t border-white/10 pt-4">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-[#9aa5b1]">
                    <History className="h-3.5 w-3.5" />
                    Recent logs
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-[#7a8592]">
                    {workoutLogs.length}
                  </span>
                </div>

                <div className="divide-y divide-white/8 rounded-xl border border-white/10 bg-[#1c2026]/60 px-3">
                  {workoutLogs.slice(0, 8).map((log) => {
                    const ex = EXERCISES.find((e) => e.id === log.exerciseId);
                    const dateLabel = new Date(log.createdAtMs).toLocaleDateString(undefined, {
                      month: 'short',
                      day: 'numeric',
                    });
                    return (
                      <div key={log.id} className="flex items-center justify-between gap-2 py-2.5">
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-white">
                            {ex?.name ?? log.exerciseId}
                          </div>
                          <div className="font-mono text-[11px] tabular-nums text-[#8b96a3]">
                            {log.setsCompleted} × {log.repsCompleted}
                            <span className="mx-1.5 opacity-50">·</span>
                            <span className="font-sans">{dateLabel}</span>
                          </div>
                        </div>
                        {onDeleteLog && (
                          <button
                            type="button"
                            onClick={() => onDeleteLog(log.id)}
                            aria-label={`Delete log for ${ex?.name ?? log.exerciseId}`}
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#7a8592] hover:bg-white/10 hover:text-white"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}

interface ExerciseRowProps {
  exercise: Exercise;
  active: boolean;
  inRoutine: boolean;
  showMuscles?: boolean;
  onPlay: () => void;
  onToggleRoutine: () => void;
}

function ExerciseRow({
  exercise,
  active,
  inRoutine,
  showMuscles = false,
  onPlay,
  onToggleRoutine,
}: ExerciseRowProps) {
  return (
    <div className="flex items-center justify-between gap-2 py-2.5">
      <button
        type="button"
        onClick={onPlay}
        className="group min-w-0 flex-1 text-left"
      >
        <div
          className={`truncate text-[13.5px] font-medium transition-colors ${
            active ? 'text-[#60a5fa]' : 'text-[#f2f4f7] group-hover:text-[#60a5fa]'
          }`}
        >
          {exercise.name}
        </div>
        <div className="mt-0.5 truncate text-[11.5px] text-[#8b96a3]">
          {showMuscles
            ? exercise.primaryMuscles.map((m) => MUSCLES[m].name).join(' · ')
            : exercise.difficulty}
          <span className="mx-1.5 opacity-50">·</span>
          <span className="font-mono tabular-nums">{exercise.reps}</span>
        </div>
      </button>
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={onToggleRoutine}
          aria-label={inRoutine ? 'Remove from routine' : 'Add to routine'}
          className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
            inRoutine
              ? 'bg-[#3b82f6]/18 text-[#60a5fa]'
              : 'text-[#8b96a3] hover:bg-white/10 hover:text-white'
          }`}
        >
          {inRoutine ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          onClick={onPlay}
          aria-label={`Animate ${exercise.name}`}
          className={`flex h-7 items-center gap-1 rounded-lg px-2.5 text-xs font-medium transition-colors ${
            active
              ? 'bg-[#2563eb] text-white'
              : 'bg-white/8 text-white hover:bg-[#2563eb] hover:text-white'
          }`}
        >
          <Play className="h-3 w-3 fill-current" />
          Demo
        </button>
      </div>
    </div>
  );
}
