import type { DualFocusCropSettings } from "./dualFocusSchema";

export type Provider = "local" | "groq" | "openrouter" | "gemini";
export type Layout = "fill" | "fit_blur" | "split_screen" | "dual_focus";
export type JobMode = "auto_clips" | "dual_focus";
export type SocialTemplate = "none" | "x" | "instagram" | "headline";
export type Platform = "youtube" | "instagram";
export type VideoEncoder = "auto" | "h264_nvenc" | "libx264" | "h264_qsv";

export type TitleVariant = {
  id: string;
  title: string;
  label?: string;
  angle?: string;
};

export type ThumbnailOption = {
  id: string;
  concept: string;
  label: string;
  hook_text: string;
  file: string;
  frame_time?: number;
  score?: number;
  rationale?: string;
  safe_zones?: { bottom_right_clear?: boolean; max_words?: number };
};

export type ClipChapter = {
  time: string;
  label: string;
};

export type ClipSeo = {
  primary_keyword?: string;
  youtube: {
    title: string;
    description: string;
    tags: string[];
    title_variants?: TitleVariant[];
    selected_variant?: string;
    chapters?: ClipChapter[];
  };
  instagram: { caption: string; hashtags?: string[] };
  hashtags: string[];
  keywords: string[];
  title_variants?: TitleVariant[];
  selected_title_variant?: string;
  thumbnail_hooks?: Record<string, string>;
  generated_by?: string;
  hashtag_groups?: {
    niche?: string[];
    relevant: string[];
    global?: string[];
    trending: string[];
    format?: string[];
  };
  seo_audit?: {
    title_length: number;
    mobile_front_loaded: boolean;
    chapters_count: number;
    starts_at_zero: boolean;
    niche_hashtag_count: number;
    tags_count: number;
    tags_chars: number;
    title_thumbnail_distinct: boolean;
  };
  trend_source?: string | null;
  trend_region?: string;
  trend_checked_at?: string | null;
  trend_status?: "matched" | "partial" | "no-relevant-current-trends" | "empty-feed" | "unavailable" | string;
};

export type PublishResult = {
  status: "uploading" | "published" | "error";
  /** Fractional upload progress is persisted as a percentage (0–100). */
  progress?: number;
  url?: string | null;
  id?: string;
  error?: string;
};

export type ClipSchedule = {
  status: "scheduled" | "published" | "error";
  platform: Platform | "both";
  scheduled_at: string;
  published_at?: string;
  publishAt?: string;
  error?: string;
};

export type ClipAnalytics = {
  video_id?: string;
  view_count: number;
  like_count: number;
  comment_count: number;
  views?: number;
  likes?: number;
  comments?: number;
  retention_seconds?: number;
  retentionSeconds?: number;
  updated_at: string;
};

export const PIPELINE_STAGES = [
  { id: "ingest", label: "Pull source" },
  { id: "transcribe", label: "Transcribe" },
  { id: "candidates", label: "Find windows" },
  { id: "score", label: "Rank hooks" },
  { id: "cut", label: "Cut" },
  { id: "reframe", label: "Reframe 9:16" },
  { id: "captions", label: "Burn captions" },
  { id: "export", label: "Export" },
] as const;

export type StageId = (typeof PIPELINE_STAGES)[number]["id"];

export type JobStatus = "queued" | "running" | "done" | "error";

export type ProgressInfo = {
  stage: StageId | "done" | "error";
  percent: number;
  message?: string;
  updatedAt?: number;
};

export type Clip = {
  id: string;
  title: string;
  hook: string;
  reason: string;
  score: number;
  scoreBreakdown?: Record<string, number | null>;
  soundtrack?: {
    file: string;
    name: string;
    offset_seconds: number;
    bpm?: number | null;
    volume: number;
    voice_ducking: boolean;
    selection: string;
  };
  start: number;
  end: number;
  text: string;
  kept: boolean;
  file?: string;
  videoUrl?: string;
  coverImage?: string;
  thumbnailOptions?: ThumbnailOption[];
  selectedThumbnailOption?: string;
  captionStyle?: string | null;
  encoder?: string;
  hookOverlay?: boolean;
  progressBar?: boolean;
  loudnorm?: boolean;
  template?: SocialTemplate;
  templateDisplayName?: string;
  templateHandle?: string;
  titleVariants?: TitleVariant[];
  selectedTitleVariant?: string;
  seo?: ClipSeo;
  dualFocusSettings?: DualFocusCropSettings;
  publish?: Partial<Record<Platform, PublishResult>>;
  schedule?: ClipSchedule;
  analytics?: ClipAnalytics;
};

export type DualFocusSourceOption = {
  id: string;
  kind: "upload" | "job";
  fileName?: string;
  jobId?: string;
  label: string;
  sizeBytes?: number;
  updatedAt: number;
  dualFocusSettings?: DualFocusCropSettings;
};

export type DualFocusRenderMode = "single" | "ai_clips";

export type CreateDualFocusJobInput = {
  sourceType?: "upload" | "job";
  fileName?: string;
  jobId?: string;
  settings: DualFocusCropSettings;
  renderMode?: DualFocusRenderMode;
  clipCount?: number;
  provider?: Provider;
  llmModel?: string;
  captions?: boolean;
  captionStyle?: string;
  hookOverlay?: boolean;
  progressBar?: boolean;
  trimSilence?: boolean;
  template?: SocialTemplate;
  templateDisplayName?: string;
  templateHandle?: string;
  soundtrackPath?: string;
  soundtrackVolume?: number;
  soundtrackMode?: "auto" | "manual";
  soundtrackStart?: number;
  soundtrackEnd?: number;
  soundtrackOverflow?: "trim" | "loop";
  videoEncoder?: VideoEncoder;
  loudnorm?: boolean;
  idempotencyKey?: string;
};

export type Job = {
  id: string;
  mode?: JobMode;
  renderMode?: DualFocusRenderMode;
  idempotencyKey?: string;
  dualFocusSettings?: DualFocusCropSettings;
  source: string;
  sourceKind: "url" | "file";
  clipCount: number;
  provider: Provider;
  llmModel?: string;
  vertical: boolean;
  captions: boolean;
  captionStyle: string;
  layout: Layout;
  template: SocialTemplate;
  templateDisplayName: string;
  templateHandle: string;
  videoEncoder?: VideoEncoder;
  trimSilence?: boolean;
  hookOverlay?: boolean;
  progressBar?: boolean;
  loudnorm?: boolean;
  soundtrackPath?: string;
  soundtrackVolume?: number;
  soundtrackMode?: "auto" | "manual";
  soundtrackStart?: number;
  soundtrackEnd?: number;
  soundtrackOverflow?: "trim" | "loop";
  createdAt: number;
  startedAt: number;
  status: JobStatus;
  error?: string;
  clips: Clip[];
  progressInfo?: ProgressInfo;
};

export type JobView = Job & {
  stageIndex: number;
  stageId: StageId | "done";
  progress: number;
  progressMessage?: string;
};

export type CreateJobInput = {
  sourceUrl?: string;
  fileName?: string;
  clipCount: number;
  provider: Provider;
  llmModel?: string;
  vertical: boolean;
  captions: boolean;
  captionStyle?: string;
  layout?: Layout;
  template?: SocialTemplate;
  templateDisplayName?: string;
  templateHandle?: string;
  videoEncoder?: VideoEncoder;
  trimSilence?: boolean;
  hookOverlay?: boolean;
  progressBar?: boolean;
  loudnorm?: boolean;
  soundtrackPath?: string;
  soundtrackVolume?: number;
  soundtrackMode?: "auto" | "manual";
  soundtrackStart?: number;
  soundtrackEnd?: number;
  soundtrackOverflow?: "trim" | "loop";
};

