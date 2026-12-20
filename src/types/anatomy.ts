export type MuscleId =
  | 'neck'
  | 'traps'
  | 'delts'
  | 'chest'
  | 'biceps'
  | 'triceps'
  | 'forearms'
  | 'abs'
  | 'obliques'
  | 'lats'
  | 'upperBack'
  | 'lowerBack'
  | 'glutes'
  | 'quads'
  | 'hamstrings'
  | 'calves';

export type SubMuscleId =
  // Neck
  | 'neck_front'
  // Traps
  | 'traps_upper'
  | 'traps_mid'
  // Shoulders (Deltoids)
  | 'delt_front'
  | 'delt_side'
  | 'delt_rear'
  // Chest (Pectoralis Major)
  | 'chest_upper'
  | 'chest_mid'
  | 'chest_lower'
  // Biceps & Brachialis
  | 'biceps_brachii'
  | 'brachialis'
  // Triceps
  | 'triceps_long'
  | 'triceps_lateral'
  // Forearms
  | 'forearm_flexors'
  | 'forearm_extensors'
  // Core
  | 'abs_upper'
  | 'abs_lower'
  | 'obliques_ext'
  | 'serratus'
  // Back
  | 'lats_upper'
  | 'lats_lower'
  | 'upper_back'
  | 'lower_back'
  // Glutes
  | 'glute_max'
  | 'glute_med'
  // Quads
  | 'quad_rectus'
  | 'quad_outer'
  | 'quad_inner'
  // Hamstrings
  | 'ham_outer'
  | 'ham_inner'
  // Calves & Shin
  | 'calf_gastroc'
  | 'calf_soleus'
  | 'shin_tibialis';

export interface SubMuscleInfo {
  id: SubMuscleId;
  parentId: MuscleId;
  name: string;
  shortLabel: string;
  latinName: string;
  region: BodyRegion;
  preferredView: SidePreference;
  functionSummary: string;
  trainingTip: string;
  focusY: number;
  focusAzimuth: number;
  labelSide: 'left' | 'right';
}

export type BodyRegion = 'upper' | 'core' | 'lower';

export type SidePreference = 'front' | 'back' | 'side';

export type EquipmentType = 'none' | 'floor' | 'pullupBar' | 'dipBars' | 'lowBar';

export type Difficulty = 'Beginner' | 'Intermediate' | 'Advanced';

export type StancePreset = 'flex' | 'neutral';

export type StudioTheme = 'studio' | 'obsidian';

export type CameraPreset = 'hero' | 'front' | 'back' | 'side';

export interface MuscleInfo {
  id: MuscleId;
  name: string;
  latinName: string;
  region: BodyRegion;
  preferredView: SidePreference;
  functionSummary: string;
  trainingTip: string;
  /** Default camera look-at height (meters) when focusing this muscle */
  focusY: number;
  /** Preferred camera offset direction */
  focusAzimuth: number;
  /** Side offset for floating anatomy leader label */
  labelSide: 'left' | 'right';
}

export type ExerciseAnimationId =
  | 'pushup'
  | 'wide_pushup'
  | 'diamond_pushup'
  | 'decline_pushup'
  | 'pike_pushup'
  | 'pullup'
  | 'chinup'
  | 'australian_row'
  | 'dip'
  | 'muscle_up'
  | 'dead_hang'
  | 'hanging_leg_raise'
  | 'l_sit'
  | 'plank'
  | 'side_plank'
  | 'hollow_body'
  | 'bicycle_crunch'
  | 'squat'
  | 'archer_squat'
  | 'reverse_lunge'
  | 'split_squat'
  | 'glute_bridge'
  | 'single_leg_rdl'
  | 'good_morning'
  | 'superman'
  | 'ytw_raise'
  | 'calf_raise'
  | 'single_calf_raise'
  | 'pike_shrug'
  | 'handstand_hold'
  | 'wrist_pushup'
  | 'neck_control';

export interface Exercise {
  id: string;
  name: string;
  animationId: ExerciseAnimationId;
  primaryMuscles: MuscleId[];
  secondaryMuscles: MuscleId[];
  difficulty: Difficulty;
  equipment: EquipmentType;
  sets: string;
  reps: string;
  tempo: string;
  rest: string;
  cycleDuration: number; // seconds per rep/breath cycle at 1x speed
  cameraView: SidePreference | 'angle';
  cameraDistance: number;
  cameraY: number;
  description: string;
  cues: string[];
  mistake: string;
}

export interface RoutineItem {
  exerciseId: string;
  sets: number;
  reps: string;
}
