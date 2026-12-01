import type { ExportProgress, ExportResult, ExportSettings } from './export-formats'
import type { OverlayImage } from './ffmpeg-graph'
import type { ToolResult } from './ai-tools'
import type { ModelStatus } from './models'
import type { CreateVoiceRequest, CustomVoice, VoiceSupport } from './voices'
import type {
  AreaRect,
  CaptureSource,
  DisplayInfo,
  FileRole,
  RecorderCommand,
  RecorderSession,
  RecorderStatus,
  RecorderSummary,
  RecorderSupport,
  RecordingOptions,
  RecordingResult
} from './recording'
import type { RecoverySnapshot, UpdateStatus } from './updates'
import type { WavFormat } from './voiceover'
import type {
  GenerationJob,
  GenerationRequest,
  GenerationService,
  GenerationSettings,
  GenerationSettingsUpdate,
  ModelCapabilities
} from './generation'
import type { AssistantEvent, AssistantSettings, ProviderId, ProviderUpdate } from './assistant'
import type { LibraryTransition, PackSound, PackStatus } from './packs'
import type { MySound } from './sounds'
import type { TransitionParamValue } from './transitions'
import type {
  AiStatus,
  AppSettings,
  Filmstrip,
  MediaAnalysis,
  MediaFileList,
  ProbeResult,
  Project,
  ProxyStatus,
  RecentProject,
  SampledFrame,
  ToolInfo,
  Waveform
} from './types'

export type MenuCommand =
  | 'new-project'
  | 'open-project'
  | 'save'
  | 'save-as'
  | 'import-media'
  | 'export'
  | 'close-project'
  | 'undo'
  | 'redo'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'duplicate'
  | 'delete'
  | 'ripple-delete'
  | 'select-all'
  | 'split'
  | 'add-marker'
  | 'add-text'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-fit'
  | 'toggle-snapping'
  | 'play-pause'
  | 'go-start'
  | 'go-end'
  | 'preferences'
  | 'shortcuts'
  | 'about'
  | 'check-updates'
  | 'new-recording'
  | 'record-voiceover'

export type ClaudeCodeResult =
  | { ok: true }
  /** The command to run by hand, when the claude command was not found or failed. */
  | { ok: false; reason: 'not-found' | 'failed'; command: string; error?: string }

export interface OpenedProject {
  path: string
  data: unknown
}

export interface ExportRequest {
  project: Project
  settings: ExportSettings
  /** PNG bytes for text clips (keyed by clip id) and for masks, borders and vignettes (`fxImageKey`). */
  overlays: Record<string, { png: Uint8Array; width: number; height: number }>
}

export type { OverlayImage }

/**
 * One frame of a transition for the export: the outgoing and incoming layers as straight RGBA at the
 * export size (null for nothing), mixed by the renderer with the transition's shader.
 */
export interface MixRequest {
  id: number
  type: string
  params: Record<string, TransitionParamValue>
  width: number
  height: number
  progress: number
  from: Uint8Array | null
  to: Uint8Array | null
}

export interface AiCall {
  callId: number
  name: string
  args: Record<string, unknown>
}

export interface KificutApi {
  platform: string
  homeDir: string
  versions: { app: string; electron: string; chrome: string; node: string }
  getPathForFile(file: File): string

  media: {
    pick(): Promise<string[]>
    probe(paths: string[]): Promise<ProbeResult[]>
    poster(path: string, duration: number): Promise<string | null>
    filmstrip(path: string, duration: number): Promise<Filmstrip | null>
    waveform(path: string): Promise<Waveform | null>
    exists(paths: string[]): Promise<boolean[]>
    locate(name: string): Promise<string | null>
    proxy(path: string): Promise<ProxyStatus>
    onProxyProgress(callback: (path: string, status: ProxyStatus) => void): () => void
    listFiles(folder: string, recursive: boolean): Promise<MediaFileList>
    sampleFrames(
      path: string,
      duration: number,
      count: number,
      start?: number,
      end?: number
    ): Promise<SampledFrame[]>
    analyze(path: string, duration: number, hasVideo: boolean, hasAudio: boolean): Promise<MediaAnalysis>
    /** Mono PCM samples of the file's audio, for speech recognition. */
    decodeAudio(path: string, sampleRate: number): Promise<Float32Array>
    /** Saves generated audio (WAV bytes) to Documents/Kificut/Generated and returns the path. */
    saveGenerated(name: string, data: Uint8Array): Promise<string>
  }

  packs: {
    list(): Promise<PackStatus[]>
    install(id: string): Promise<PackStatus>
    cancel(id: string): Promise<void>
    remove(id: string): Promise<PackStatus>
    /** The installed GL Transitions, or none. */
    transitions(): Promise<LibraryTransition[]>
    /** The installed library sounds, with `file` as an absolute path. */
    sounds(): Promise<PackSound[]>
    onStatus(callback: (status: PackStatus) => void): () => void
  }

  sounds: {
    /** Writes one of Kificut's own sounds (WAV bytes) to Documents/Kificut/Sounds and returns the path. */
    saveBuiltin(name: string, wav: Uint8Array): Promise<string>
    /** Copies a library sound to Documents/Kificut/Sounds and returns the path. */
    usePack(id: string): Promise<string>
    mine(): Promise<MySound[]>
    addMine(): Promise<MySound[]>
    openMine(): Promise<void>
  }

  models: {
    list(): Promise<ModelStatus[]>
    install(id: string): Promise<ModelStatus>
    cancel(id: string): Promise<void>
    remove(id: string): Promise<ModelStatus>
    onStatus(callback: (status: ModelStatus) => void): () => void
  }

  /** The user's own voices, spoken by Chatterbox Turbo in a background process. */
  voices: {
    support(): Promise<VoiceSupport>
    list(): Promise<CustomVoice[]>
    /** Cleans up and stores the reference recording. Rejects when there is too little speech. */
    create(request: CreateVoiceRequest): Promise<CustomVoice>
    rename(id: string, name: string): Promise<CustomVoice>
    remove(id: string): Promise<void>
    /** Says the text in the voice and saves a WAV file in Documents/Kificut/Generated. */
    speak(id: string, text: string, speed: number): Promise<{ path: string; duration: number }>
    /** Stops the voiceover being made; `speak` then rejects. */
    cancel(): Promise<void>
    /** Asks for the microphone where the system requires it (macOS). Resolves false if refused. */
    allowMicrophone(): Promise<boolean>
    pickFile(): Promise<string | null>
    onStatus(callback: (message: string) => void): () => void
    onChange(callback: (voices: CustomVoice[]) => void): () => void
  }

  /**
   * Screen and camera recording. The editor window sets up and starts a recording; a small recorder
   * window does the capturing and encoding and streams the files to the main process.
   */
  recorder: {
    support(): Promise<RecorderSupport>
    sources(): Promise<CaptureSource[]>
    /** Lets the user drag out an area of a screen. Resolves null when cancelled. */
    pickArea(displayId: number): Promise<AreaRect | null>
    /** Asks for the camera where the system requires it (macOS). */
    allowCamera(): Promise<boolean>
    start(options: RecordingOptions): Promise<void>
    command(command: RecorderCommand): Promise<void>
    /** Opens the recordings folder, or shows a file in it. */
    reveal(path?: string): Promise<void>
    /** null when no recording is running. */
    onStatus(callback: (status: RecorderStatus | null) => void): () => void
    onResult(callback: (result: RecordingResult) => void): () => void
    onError(callback: (message: string) => void): () => void
    /**
     * Recordings and voiceover takes that were interrupted (for example by a crash) and have been
     * saved since. Only the first call after Kificut starts returns them.
     */
    recovered(): Promise<string[]>

    /* Used by the recorder windows. */
    session(): Promise<RecorderSession>
    write(role: FileRole, position: number, data: Uint8Array): Promise<void>
    report(status: RecorderStatus): void
    layout(view: 'countdown' | 'bar' | 'hidden'): Promise<void>
    finish(summary: RecorderSummary): Promise<void>
    fail(message: string): Promise<void>
    discarded(): Promise<void>
    onCommand(callback: (command: RecorderCommand) => void): () => void
    areaDisplay(): Promise<DisplayInfo>
    areaDone(area: AreaRect | null): Promise<void>
    cameraView(): Promise<{ deviceId: string; shape: 'circle' | 'wide' }>
  }

  /**
   * Voiceover takes recorded in the editor window. The window captures the microphone and sends
   * PCM samples; the main process writes them to a WAV file in the recordings folder.
   */
  voiceover: {
    /** Asks for the microphone where the system requires it (macOS). Resolves false if refused. */
    allowMicrophone(): Promise<boolean>
    /** Creates the file for a take. */
    begin(format: WavFormat): Promise<{ id: string; path: string }>
    /** Appends samples, in the take's format. */
    write(id: string, data: Uint8Array): Promise<void>
    /** Completes the file and returns its path. */
    finish(id: string): Promise<string>
    discard(id: string): Promise<void>
  }

  /** Scenes and pictures (Google, fal.ai, ComfyUI). Keys stay in the main process. */
  generation: {
    settings(): Promise<GenerationSettings>
    update(update: GenerationSettingsUpdate): Promise<GenerationSettings>
    capabilities(service: GenerationService, model: string): Promise<ModelCapabilities>
    /** A short note on the expected cost. */
    estimate(request: GenerationRequest): Promise<string>
    start(request: GenerationRequest): Promise<GenerationJob>
    cancel(id: number): Promise<void>
    jobs(): Promise<GenerationJob[]>
    /** Checks the saved key or address. Resolves with a short message, or rejects. */
    test(service: GenerationService): Promise<string>
    pickWorkflow(): Promise<string | null>
    onJob(callback: (job: GenerationJob) => void): () => void
  }

  /** FFmpeg work for the local AI features. */
  localAi: {
    /** Small square RGB frames through the file, for footage search. */
    searchFrames(
      path: string,
      duration: number
    ): Promise<{ times: number[]; width: number; height: number; data: Uint8Array }>
    readSearchIndex(path: string, model: string): Promise<string | null>
    writeSearchIndex(path: string, model: string, data: string): Promise<void>
    /** Writes a denoised copy of the file's sound and returns its path. */
    reduceNoise(path: string, strength: number, duration: number): Promise<string>
    onNoiseProgress(callback: (path: string, fraction: number) => void): () => void
    startMatte(
      path: string,
      start: number,
      duration: number,
      fps: number,
      width: number,
      height: number
    ): Promise<{ id: number; width: number; height: number; frames: number }>
    readMatteFrames(id: number, max: number): Promise<Uint8Array>
    writeMatteMasks(id: number, masks: Uint8Array): Promise<void>
    finishMatte(id: number): Promise<string>
    cancelMatte(id: number): Promise<void>
  }

  updates: {
    status(): Promise<UpdateStatus>
    /** Checks now and reports the result even when there is nothing new. */
    check(): Promise<UpdateStatus>
    /** Closes Kificut and installs the downloaded update. Save a recovery copy first. */
    install(): Promise<void>
    onStatus(callback: (status: UpdateStatus) => void): () => void
  }

  recovery: {
    save(snapshot: RecoverySnapshot): Promise<void>
    read(): Promise<RecoverySnapshot | null>
    clear(): Promise<void>
  }

  assistant: {
    settings(): Promise<AssistantSettings>
    updateProvider(update: ProviderUpdate): Promise<AssistantSettings>
    setActive(id: ProviderId | null): Promise<AssistantSettings>
    /** Models the provider offers. Also checks that the key and address work. */
    listModels(id: ProviderId): Promise<Array<{ id: string; name: string }>>
    /** Starts a reply; progress arrives through onEvent. Returns the turn id. */
    send(text: string): Promise<number>
    stop(): Promise<void>
    /** Forgets the conversation. */
    reset(): Promise<void>
    onEvent(callback: (event: AssistantEvent) => void): () => void
  }

  ai: {
    /** Tool calls arriving from a connected assistant. Answer each with respond(). */
    onCall(callback: (call: AiCall) => void): () => void
    respond(callId: number, result: ToolResult): void
    /** Tells Kificut the renderer can take tool calls. */
    ready(): void
    status(): Promise<AiStatus>
    onStatus(callback: (status: AiStatus) => void): () => void
    /** Opens the bundled Claude Desktop connector so Claude Desktop installs it. */
    installClaude(): Promise<{ ok: boolean; error?: string }>
    /** Registers Kificut with Claude Code through its `claude mcp add` command. */
    connectClaudeCode(): Promise<ClaudeCodeResult>
  }

  project: {
    open(): Promise<OpenedProject | null>
    openPath(path: string): Promise<OpenedProject>
    save(path: string | null, data: unknown, suggestedName: string): Promise<string | null>
    recent(): Promise<RecentProject[]>
    removeRecent(path: string): Promise<RecentProject[]>
    setState(state: { dirty: boolean; title: string; hasProject: boolean }): void
  }

  exporter: {
    chooseOutput(defaultName: string, extension: string, formatLabel: string): Promise<string | null>
    start(request: ExportRequest): Promise<ExportResult>
    cancel(): Promise<void>
    onProgress(callback: (progress: ExportProgress) => void): () => void
    /** Mixes transition frames for the export. */
    onMix(callback: (request: MixRequest) => void): () => void
    mixed(id: number, result: Uint8Array | { error: string }): Promise<void>
  }

  settings: {
    get(): Promise<AppSettings>
    set(patch: Partial<AppSettings>): Promise<AppSettings>
    tools(): Promise<ToolInfo>
    pickBinary(): Promise<string | null>
  }

  shell: {
    showItemInFolder(path: string): void
    openExternal(url: string): void
  }

  app: {
    closeWindow(force: boolean): void
    onMenuCommand(callback: (command: MenuCommand) => void): () => void
    onCloseRequest(callback: () => void): () => void
    onOpenProject(callback: (path: string) => void): () => void
  }
}

export const IPC = {
  mediaPick: 'media:pick',
  mediaProbe: 'media:probe',
  mediaPoster: 'media:poster',
  mediaFilmstrip: 'media:filmstrip',
  mediaWaveform: 'media:waveform',
  mediaExists: 'media:exists',
  mediaLocate: 'media:locate',
  mediaProxy: 'media:proxy',
  mediaProxyProgress: 'media:proxy-progress',
  projectOpen: 'project:open',
  projectOpenPath: 'project:open-path',
  projectSave: 'project:save',
  projectRecent: 'project:recent',
  projectRemoveRecent: 'project:remove-recent',
  projectState: 'project:state',
  exportChoose: 'export:choose',
  exportStart: 'export:start',
  exportCancel: 'export:cancel',
  exportProgress: 'export:progress',
  exportMix: 'export:mix',
  exportMixed: 'export:mixed',
  packsList: 'packs:list',
  packsInstall: 'packs:install',
  packsCancel: 'packs:cancel',
  packsRemove: 'packs:remove',
  packsTransitions: 'packs:transitions',
  packsSounds: 'packs:sounds',
  packsStatus: 'packs:status',
  soundsSaveBuiltin: 'sounds:save-builtin',
  soundsUsePack: 'sounds:use-pack',
  soundsMine: 'sounds:mine',
  soundsAddMine: 'sounds:add-mine',
  soundsOpenMine: 'sounds:open-mine',
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  settingsTools: 'settings:tools',
  settingsPickBinary: 'settings:pick-binary',
  shellShow: 'shell:show',
  shellOpen: 'shell:open',
  appClose: 'app:close',
  appMenu: 'app:menu',
  appCloseRequest: 'app:close-request',
  appOpenProject: 'app:open-project',
  mediaListFiles: 'media:list-files',
  mediaSampleFrames: 'media:sample-frames',
  mediaAnalyze: 'media:analyze',
  aiCall: 'ai:call',
  aiResult: 'ai:result',
  aiReady: 'ai:ready',
  aiStatus: 'ai:status',
  aiStatusChanged: 'ai:status-changed',
  aiInstallClaude: 'ai:install-claude',
  mediaDecodeAudio: 'media:decode-audio',
  mediaSaveGenerated: 'media:save-generated',
  modelsList: 'models:list',
  modelsInstall: 'models:install',
  modelsCancel: 'models:cancel',
  modelsRemove: 'models:remove',
  modelsStatus: 'models:status',
  voicesSupport: 'voices:support',
  voicesList: 'voices:list',
  voicesCreate: 'voices:create',
  voicesRename: 'voices:rename',
  voicesRemove: 'voices:remove',
  voicesSpeak: 'voices:speak',
  voicesCancel: 'voices:cancel',
  voicesMicrophone: 'voices:microphone',
  voicesPickFile: 'voices:pick-file',
  voicesStatus: 'voices:status',
  voicesChanged: 'voices:changed',
  recorderSupport: 'recorder:support',
  recorderSources: 'recorder:sources',
  recorderPickArea: 'recorder:pick-area',
  recorderAllowCamera: 'recorder:allow-camera',
  recorderStart: 'recorder:start',
  recorderCommand: 'recorder:command',
  recorderReveal: 'recorder:reveal',
  recorderStatus: 'recorder:status',
  recorderResult: 'recorder:result',
  recorderError: 'recorder:error',
  recorderRecovered: 'recorder:recovered',
  recorderSession: 'recorder:session',
  recorderWrite: 'recorder:write',
  recorderReport: 'recorder:report',
  recorderLayout: 'recorder:layout',
  recorderFinish: 'recorder:finish',
  recorderFail: 'recorder:fail',
  recorderDiscarded: 'recorder:discarded',
  recorderToWindow: 'recorder:to-window',
  recorderAreaDisplay: 'recorder:area-display',
  recorderAreaDone: 'recorder:area-done',
  recorderCameraView: 'recorder:camera-view',
  voiceoverMicrophone: 'voiceover:microphone',
  voiceoverBegin: 'voiceover:begin',
  voiceoverWrite: 'voiceover:write',
  voiceoverFinish: 'voiceover:finish',
  voiceoverDiscard: 'voiceover:discard',
  updatesStatus: 'updates:status',
  generationSettings: 'generation:settings',
  generationUpdate: 'generation:update',
  generationCapabilities: 'generation:capabilities',
  generationEstimate: 'generation:estimate',
  generationStart: 'generation:start',
  generationCancel: 'generation:cancel',
  generationJobs: 'generation:jobs',
  generationTest: 'generation:test',
  generationPickWorkflow: 'generation:pick-workflow',
  generationEvent: 'generation:event',
  localAiSearchFrames: 'local-ai:search-frames',
  localAiReadIndex: 'local-ai:read-index',
  localAiWriteIndex: 'local-ai:write-index',
  localAiReduceNoise: 'local-ai:reduce-noise',
  localAiNoiseProgress: 'local-ai:noise-progress',
  localAiStartMatte: 'local-ai:start-matte',
  localAiReadFrames: 'local-ai:read-frames',
  localAiWriteMasks: 'local-ai:write-masks',
  localAiFinishMatte: 'local-ai:finish-matte',
  localAiCancelMatte: 'local-ai:cancel-matte',
  updatesGet: 'updates:get',
  updatesCheck: 'updates:check',
  updatesInstall: 'updates:install',
  recoverySave: 'recovery:save',
  recoveryRead: 'recovery:read',
  recoveryClear: 'recovery:clear',
  aiConnectClaudeCode: 'ai:connect-claude-code',
  assistantSettings: 'assistant:settings',
  assistantUpdateProvider: 'assistant:update-provider',
  assistantSetActive: 'assistant:set-active',
  assistantListModels: 'assistant:list-models',
  assistantSend: 'assistant:send',
  assistantStop: 'assistant:stop',
  assistantReset: 'assistant:reset',
  assistantEvent: 'assistant:event'
} as const
