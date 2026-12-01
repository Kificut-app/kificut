# Architecture

This document describes how Kificut is put together, for people who want to change it.

## Processes

Kificut follows the standard Electron split.

- **Main** (`src/main`) owns the window, the native menu, file dialogs, the file system and every FFmpeg process. Nothing in the renderer touches Node APIs directly.
- **Preload** (`src/preload`) exposes a typed API as `window.kificut`. The renderer runs with `contextIsolation` and `sandbox` enabled.
- **Renderer** (`src/renderer`) is a React app that holds the project, draws the UI and plays back the timeline.

`src/shared/ipc.ts` defines the full API and channel names, so both sides are checked against the same types.

## Project model

`src/shared/types.ts` is the source of truth. A few conventions:

- All times are seconds as floating point numbers. Edits snap them to the project frame rate.
- A clip has a `start` and `duration` on the timeline, an `inPoint` in the source, and a `speed`. The source range it uses is `inPoint` to `inPoint + duration * speed`.
- Tracks are stored in compositing order. Video tracks earlier in the array are drawn first, which puts them at the bottom. The timeline shows video tracks reversed so the top track is on top.
- Clips that share a `linkId` (usually the picture and sound from one file) are selected, moved, trimmed and split together.
- Project files are JSON (`.kificut`). On save, the main process also stores each media path relative to the project file so a moved project can find its media again.

## State and undo

The renderer keeps the project in a Zustand store (`store/editor.ts`). Projects are immutable; every change goes through Immer.

- `commit(recipe, coalesceKey?)` applies a change and pushes the previous project onto the undo stack. Changes with the same coalesce key within a short window merge into one step, which is how slider drags stay a single undo.
- `beginGesture`, `updateGesture` and `endGesture` are used for pointer drags. Each update is applied to the project as it was when the gesture began, which keeps the math simple (always "original position plus delta") and produces one undo step at the end.
- The project is dirty whenever it is not the same object as the last saved one, so undoing back to the saved state clears the dirty flag.

Editing operations that do not depend on the store (overwrite, split, ripple delete, snapping) live in `lib/timeline.ts` and are unit tested.

## Preview

`engine/player.ts` drives the program monitor.

1. For each clip within a couple of seconds of the playhead it keeps a media element (`<video>`, `<audio>` or `<img>`). Elements far from the playhead are released.
2. A master clock based on `performance.now()` advances the playhead. Active elements are started at the right source time and re-seeked if they drift more than a fifth of a second.
3. Audio elements go through Web Audio: one gain node per clip for volume and fades, then a master bus with analysers for the meter. Video elements are muted, because sound comes from the linked audio clips.
4. Every frame while playing, or after a seek while paused, visible layers are drawn bottom to top by the compositor.

The compositor (`engine/compositor.ts`) is a single WebGL 2 shader that draws each layer as a textured quad. Its color math mirrors FFmpeg's `eq` filter: contrast, brightness and gamma act on luma and saturation scales chroma. Layer geometry (fit, scale, crop, rotation) comes from `src/shared/geometry.ts`, which the export uses as well. If WebGL 2 is not available, `engine/canvas-compositor.ts` draws the same geometry with a 2D canvas.

Local files are served to the renderer through the `media://` protocol registered in `src/main/protocol.ts`. It handles HTTP range requests, which video elements need to seek.

## Media

When files are imported, the main process runs FFprobe (`src/main/media.ts`) to read duration, size, frame rate, codecs and rotation. It also produces, on demand and cached under the user data folder:

- a poster frame for the media panel,
- a strip of thumbnails for the timeline,
- a waveform as 100 peaks per second,
- an H.264 preview copy for footage Chromium cannot decode.

Whether a file needs a preview copy is decided in `lib/media.ts` from the container and codecs, and can be forced for large footage in Settings.

## Export

1. The renderer rasterizes every text clip in the export range to a PNG using the same code as the preview (`engine/text.ts`), and sends the project, settings and PNGs to the main process.
2. `buildRenderPlan` in `src/shared/ffmpeg-graph.ts` turns the timeline into FFmpeg inputs and one filter graph:
   - a `color` source as the background canvas,
   - per visual clip: trim with input seeking, speed with `setpts`, `hflip`/`vflip`, `crop`, `scale`, `eq`, `rotate`, opacity with `colorchannelmixer`, fades with `fade` on the alpha channel, then `overlay` at the computed position,
   - per audio clip: `atempo` for speed, `volume`, `afade`, `adelay` to place it in time, then `amix` for all of them.
3. The graph is written to a temporary file and passed with `-/filter_complex` (or `-filter_complex_script` on FFmpeg 6 and older) so very large projects do not run into command line limits on Windows.
4. Progress comes from `-progress pipe:1` and is forwarded to the export dialog and the taskbar or dock icon.

`src/shared/ffmpeg-graph.integration.test.ts` renders a project with every kind of layer through the real FFmpeg in each output format.

## Effects

A clip can carry a `mask` (shape), a `border`, a `shadow` and a list of `effects`, all optional so older projects open unchanged. `src/shared/effects.ts` defines them, the effect registry (parameters, ranges and defaults, which the inspector and the assistant tool schema are built from) and the math the preview and the export must agree on: color matrices, pixelate blocks, RGB split offsets, shadow padding and the Camera Shake curve, which the export writes as an FFmpeg expression (a test evaluates both).

Each layer goes through the same steps in both renderers: flip, crop and scale to its size in output pixels; color; effects in order; mask (alpha times the mask image); border (overlaid); shadow (the layer is padded, a blurred and offset copy of its alpha in the shadow color goes underneath); then rotation, opacity and fades.

- **Images**: masks, borders and vignettes are drawn with the 2D canvas in `engine/decor.ts` at the layer's pixel size. The preview uploads them as textures; for the export the renderer draws them again at the export size (`exportLayerSize`) and sends them as PNG files with the text layers, keyed by `fxImageKey`.
- **Preview** (`engine/fx.ts`, `engine/fx-gl.ts`): a clip with effects is drawn at its own size into a texture, each effect is a fragment shader pass between pooled textures, and the result is drawn at the layer's corners (padded for a shadow). Clips without effects keep the single draw call. The shaders follow the FFmpeg filters: Gaussian blur against `gblur` with `steps=4`, a 5x5 luma unsharp mask, block averages for pixelate, `chromakey`'s U/V distance with `despill`, `noise` strength measured at 0.65 per unit of standard deviation, and `overlay`'s straight alpha blending.
- **Export** (`ClipChain` in `ffmpeg-graph.ts`): filters that keep transparency share one statement; others (`eq`, `unsharp`) run with the alpha split off and merged back. Masks and vignettes are `blend` in planar RGB with alpha (`c3_mode=multiply` for the mask), glow is a split, threshold `lutrgb`, `gblur` and a screen blend, and Camera Shake moves the final `overlay`.
- **Canvas fallback**: shape, border, shadow, vignette and pixelate match; blur and the color effects use CSS filters; the rest are skipped.

## Transitions

A transition sits on a clip edge (`Clip.transitionIn`, `Clip.transitionOut`: a type, a length and the settings that differ from the defaults). `resolveTransitions` in `src/shared/transitions.ts` decides where each one runs: when another clip on the same track touches that edge, between the two clips and centered on the cut (at most as long as the shorter clip; the incoming clip's transition wins if both have one); otherwise from or to what is below (at most half the clip). During its window the transition draws both clips, so `ownSpan` is where a clip draws itself and `neededSpan` where its picture is needed, past its edges. There the clip shows the next frames of its source, or holds its first or last frame when the source has none. A transition replaces the fade on its edge (`withoutTransitionFades`).

Every transition is a [GL Transition](https://gl-transitions.com/spec): GLSL with `vec4 transition(vec2 uv)` from `getFromColor`, `getToColor`, `progress` and `ratio`. Kificut's own are in `engine/transition-shaders.ts`; the GL Transitions library is downloaded on request (see Libraries). `engine/transition-gl.ts` compiles one into a program with a wrapper that reads the engine's top-row-first textures, works in premultiplied color (so a picture in picture mixes correctly with the tracks below) and falls back to a cross dissolve when a shader does not compile.

- **Preview** (`Compositor.drawTransition`): both clips are drawn as they would be on screen, effects included, into canvas-size textures, then the transition's program draws onto the screen with premultiplied blending. The player keeps each clip's media element through the transition window. The 2D canvas fallback cross dissolves.
- **Export** (`src/main/export.ts`): before the final render, each transition in the export range (`planTransitions`, on the export's frame grid) is rendered on its own. `buildLayerPlan` renders each of the two clips over a transparent picture at the export size, past its edges, with `tpad` holding frames where the source ends, and FFmpeg streams them as raw RGBA. The main process sends each pair of frames to the editor (`exporter.onMix`), where `engine/export-mix.ts` runs the same program on the GPU, reads the result back and returns it. A third FFmpeg writes the frames losslessly (FFV1 with alpha). `buildRenderPlan` then stops each clip where its transition begins and overlays that file in the track's place, timestamped from the frame count so every frame lands exactly. Without WebGL 2 the mix is a cross dissolve on the CPU.
- **Tests**: `transitions.test.ts` covers where transitions run, `ffmpeg-graph.test.ts` the plans, and `transition-export.integration.test.ts` runs the whole export path through the real FFmpeg with a CPU mix and checks the colors on both sides of the cut.

## Sound effects

Kificut's own sound effects (`src/shared/sounds.ts`) are recipes for [@clipkit/sfx](https://github.com/clipkit-video/clipkit), a small synthesizer with no dependencies. The editor renders a recipe (`lib/sound-synth.ts`, normalized to just under full scale) for listening and, when the sound is used, as a WAV in `Documents/Kificut/Sounds/Kificut` (`src/main/sounds.ts`). The synthesis is deterministic, so no audio ships with the app. Sounds from a library are copied next to them when first used, and My Sounds is a folder there. `store/sounds.ts` imports the file and places it on a free audio track.

## Libraries

The optional libraries are npm packages (`src/shared/packs.ts`): GL Transitions (`gl-transitions`) and UI SFX (`uisfx`), each pinned to one version with the SHA-512 from the registry's integrity field. `src/main/packs.ts` downloads the package file with `download.ts`, checks it, and reads only what Kificut uses out of the tarball (`tar.ts`, which skips links and paths that would leave the folder): for GL Transitions the transitions that need no extra textures, with their shaders reduced to ASCII, as `transitions.json`; for UI SFX the Ogg files and a list of them from the package's manifest. They live in `<userData>/packs/<id>` with the licenses. The editor loads them into `store/library.ts`.

## Assistant connector

Assistants such as Claude edit through a fixed set of tools defined once in `src/shared/ai-tools.ts`. Each tool has a JSON Schema for its input and MCP hints such as `readOnlyHint`.

```
Claude Desktop -- stdio (MCP) --> connector (connectors/claude) -- TCP 127.0.0.1 --> Kificut main -- IPC --> renderer tools
```

- **Kificut** (`src/main/connector.ts`) listens on a random port on 127.0.0.1 and writes the port and a fresh 256 bit token to `connector.json` in its user data folder, readable only by the user. A client must send the token before anything else. Calls are forwarded to the renderer, which runs them one at a time in `src/renderer/src/ai/tools.ts` and replies with MCP content (text and JPEG images). Turning off **Let Claude edit in Kificut** stops the listener and marks the file as disabled.
- **The connector** (`connectors/claude/src`) is an MCP server built on the official SDK. It lists the tools, reads `connector.json`, starts Kificut through the recorded launch command when it is closed, and relays calls. `scripts/build-connector.mjs` bundles it into one file with Vite, writes the manifest from the same tool list and packs it with `mcpb`. The bundle ships inside the app (for the Settings button) and with each release.
- **Tools** reuse the editor's own actions, so every change is one undo step and shows up live. Edits that span several actions run inside a gesture. `view_frame` renders the composited frame through the player once all visible video has seeked, and `inspect_media` and `analyze_media` use FFmpeg in the main process (frame sampling, `select=gt(scene,0.3)` and `silencedetect`), cached per file.

To add a tool, define it in `ai-tools.ts`, implement it in `ai/tools.ts` (a test checks both lists match), and rebuild the connector with `npm run build:connector`.

## Updates and recovery

- **Updates** (`src/main/updater.ts`): on Windows (and Linux AppImage) electron-updater reads `latest.yml` from the newest published GitHub release, downloads the installer in the background, checks its SHA-512 and installs it on Restart to Update or on quit. electron-builder writes `app-update.yml` into the app because of the `publish` section in `electron-builder.yml`; CI builds with `--publish never` and attaches `latest.yml` and the blockmap to the draft release. macOS only lets an app replace itself when it is signed with an Apple Developer ID, so there Kificut reads the latest release from the GitHub API, downloads the DMG for the Mac's architecture through `download.ts` (verified against the SHA-256 GitHub publishes), and opens it. Once releases are signed, the Mac can move to electron-updater too (CI would need to merge the two `latest-mac.yml` files).
- **Recovery** (`src/main/recovery.ts`, `lib/recovery.ts`): while the project has unsaved changes the renderer writes it to `recovery.json` after a short pause, and removes the file when the project is saved, closed or discarded. Before an update installs, the copy is marked `update` and the writer is frozen; at the next start an `update` copy is restored without asking and any other copy is offered.
- **Testing**: `KIFICUT_UPDATE_FEED` points electron-updater at a generic feed (a folder with `latest*.yml` and the installer) and `KIFICUT_RELEASES_API` replaces the GitHub API URL, so the flow can be tried against a local server.

## Claude Code

`src/main/claude-code.ts` registers the same MCP server the Desktop bundle uses (shipped unpacked as `resources/connectors/kificut-mcp.js`). It runs with Kificut's own executable and `ELECTRON_RUN_AS_NODE=1`, so no separate Node.js is needed, and the connector removes that variable before it starts Kificut itself. The `claude` command is looked up on PATH, in the usual install folders and inside the VS Code, Cursor and Windsurf extensions, then `claude mcp add kificut ... --scope user` is run after removing any older entry.

## Linux

Linux ships as an AppImage built with electron-builder's static runtime (`toolsets.appimage` in `electron-builder.yml`), which needs `fusermount` but not `libfuse2`. Its launcher adds `--no-sandbox` only where unprivileged user namespaces are blocked, as on Ubuntu 24.04. Inside an AppImage the executable lives in a temporary mount and Node mode does not accept the launcher's `--no-sandbox`, so Claude Code is registered as `Kificut.AppImage --mcp-server` (`src/main/mcp-mode.ts` runs the connector in the main process without opening a window), connector.json launches the AppImage itself, and `refreshClaudeCodeRegistration` points Claude Code at the new file when an update renames the AppImage.

On each start inside an AppImage, `src/main/linux-desktop.ts` writes `~/.local/share/applications/kificut.desktop` (Exec and TryExec pointing at `$APPIMAGE`, marked `X-Kificut-Managed` so a user's own entry is left alone), icons resized from the AppImage's `kificut.png` into `icons/hicolor`, and the `application/x-kificut-project` type, then runs `update-desktop-database` and `update-mime-database` when they exist. Besides the menu entry and the dock icon, this is the app's identity for Wayland portals: `desktopName` (`kificut`) must match an installed desktop file, or GNOME and xdg-desktop-portal 1.21 and later refuse screen capture and global shortcuts.

Screen recording on Wayland goes through PipeWire and the ScreenCast portal (WebRTC switches when `XDG_SESSION_TYPE` is wayland and `WAYLAND_DISPLAY` is set; `isWaylandSession` mirrors that). There `desktopCapturer.getSources` shows the portal's picker, so `RecorderSupport.systemPicker` is set: the dialog lists nothing and offers no area, and the display media handler calls `getSources` once, when the recording starts, and records what the user picked.

## Local AI models

Kokoro (text to speech) and Whisper (speech to text) run in a module worker in the renderer (`src/renderer/src/local-ai/worker.ts`) with transformers.js and ONNX Runtime Web. Chatterbox Turbo, for custom voices, is the exception: it runs in a utility process with the native runtime (see below).

- **Install** (`src/main/models.ts`): the registry in `src/shared/models.ts` pins each model to a Hugging Face commit. The main process asks the Hub API for the file list at that revision, downloads with `net.fetch` through `src/main/download.ts` (which retries dropped connections and resumes with range requests), checks every file against its published SHA-256 (LFS files) or git blob SHA-1, writes through `.part` files and finishes with a marker file. Models live in `<userData>/models`, laid out by repository id.
- **Loading**: the privileged `models://store/` scheme serves that folder to the renderer. transformers.js is pointed at it with remote models turned off, and the worker refuses any other network request, so inference never goes online.
- **eSpeak NG**: kokoro-js imports `phonemizer`, which embeds the GPL licensed eSpeak NG. Vite aliases that import to `local-ai/phonemizer.ts`, which loads the copy downloaded with the model from `models://`. Nothing GPL is bundled.
- **Threads**: Kificut turns on `SharedArrayBuffer` (it only ever shows its own pages) so ONNX Runtime can use several threads.
- **Whisper language**: transformers.js does not detect the spoken language and falls back to English, so the worker scores Whisper's language tokens after the start token on the first 30 seconds and passes the winner on.
- **More tasks**: footage search embeds a frame every 2 seconds (one FFmpeg pass in `src/main/ai-media.ts`, 224 px squares) with CLIP and caches the vectors next to the file's thumbnails; a query is compared with every frame and `findMoments` in `src/shared/search.ts` joins neighbouring matches into moments. Noise reduction runs FFmpeg's `arnndn` filter with the downloaded RNNoise model (started in the model's folder so the filter needs no escaped path) and writes FLAC. Background removal for pictures uses the transformers.js background removal pipeline (ORMBG or MODNet); for video, one FFmpeg decodes 512 px frames for MODNet, which runs directly on each frame without the pipeline's upscaling, and a second FFmpeg merges the masks back in as the alpha channel of a VP9 WebM. Chromium plays that with transparency; the export decodes it with libvpx (`MediaItem.alpha`), because FFmpeg's own VP9 decoder drops alpha.
- **Custom voices** (`src/main/voices.ts`, `voice-engine.ts`, `voice-worker.ts`): a voice is a reference recording that Chatterbox Turbo imitates, cleaned up with FFmpeg (silence trimmed, long pauses shortened, loudness evened, at most 20 seconds at 24 kHz) and stored with a small JSON file in `<userData>/voices/<id>`. Creating one requires the user's confirmation that they may use the voice. WebAssembly is not an option for this model: ONNX Runtime Web has no `GatherBlockQuantized`, which every quantized Turbo graph uses, and the full precision original Chatterbox ran at about 0.02x real time there. So `voice-engine.ts` starts `voice-worker.js` (its own entry in `electron.vite.config.ts`) as a utility process on the first request; it loads Turbo with transformers.js 4 (the `transformers-v4` alias, since kokoro-js needs version 3) and onnxruntime-node, which is a real dependency so electron-builder ships its binary for the target platform, unpacked from the asar. The worker caches what it learned from the last voice, speaks the script sentence by sentence (`splitForSpeech` in `src/shared/voices.ts`) and is stopped after three idle minutes to free about 1.5 GB. sharp, which transformers.js imports for images, resolves to a stub. Intel Macs are left out because onnxruntime-node 1.30 has no build for them.
- **Graph patch** (`src/main/onnx-patch.ts`): Turbo's 4 bit graphs leave `accuracy_level` unset on their `MatMulNBits` nodes, so ONNX Runtime unpacks the weights to floats for every multiplication. After download the installer sets it to 4 (integer dot products), which makes the language model about 25% faster with no audible difference. The patch edits only the small graph files, walking the protobuf just far enough to reach the nodes; the weight files stay as published. A reinstall finds the patched graphs no longer match their hash, downloads those few megabytes again and patches them again.
- **Features** (`local-ai/features.ts`): voiceovers are encoded to WAV and saved through the main process; transcripts are cached per file, model and language; `captionsForClip` maps source time segments onto a clip with its trims and speed. The same functions back the Voice tab, the Generate Captions menu item and the `generate_voiceover`, `transcribe_media` and `add_captions` tools. Nothing is bundled with the app: `list_ai_models` and `install_ai_model` let an assistant install a model on request.

## Generation

Scenes and pictures come from services behind one `Adapter` interface in `src/main/generation`: `google.ts` (the Gemini API's Interactions endpoint; scenes come back as a Files API download, pictures inline), `fal.ts` (fal.ai's queue; each model's OpenAPI schema decides which fields are sent, so new fal.ai models work without code changes, and a text-to-video model with a starting picture switches to its image-to-video sibling) and `comfyui.ts` (the user's API-format workflow with `{{prompt}}` style placeholders, the starting picture uploaded for a LoadImage node). Each adapter reports what a model accepts (`capabilities`), what it should cost (`estimate`) and runs a request.

- **Jobs** (`index.ts`) run in the main process, where the keys are: the Google key is the Assistant's Gemini key, the fal.ai key is stored with the same `safeStorage` helpers, and ComfyUI's address and workflow paths are in `generation.json`. Jobs report each step to every window and save the result in `Documents/Kificut/Generated`.
- **Editor** (`store/generation.ts`, `GeneratePanel.tsx`, `GenerationSetup.tsx`): the store imports each finished file once and, when asked, places it at the playhead from when the job started on a free track above what is there (`placeOnFreeTracks`). The starting frame is `player.capture`.
- **Tools**: `generate_media` reports the estimate and returns without doing anything unless `confirmed` is true (ComfyUI excepted), then waits up to 90 seconds for the job; `list_generations` follows longer ones.
- **Testing**: `KIFICUT_GOOGLE_API`, `KIFICUT_FAL_QUEUE`, `KIFICUT_FAL_SCHEMA` and `KIFICUT_FAL_API` point the adapters at other addresses. `generation.test.ts` runs every adapter against local mock servers, so tests never spend money.

## Recording

Screen and camera recording (`src/main/recorder.ts`, `src/renderer/src/recorder`, `src/shared/recording.ts`) is split across three kinds of windows.

- **Setup**: `RecordDialog.tsx` in the editor window lists screens and windows (`desktopCapturer.getSources` with thumbnails; screens are matched to `screen.getAllDisplays()` for their pixel size), previews the camera and microphone, and sends `RecordingOptions` to the main process. **Select Area…** opens a transparent full screen window on that display (`recorder.html?view=area`) and returns the area as fractions.
- **Recorder window** (`recorder.html?view=bar`, its own Vite page): a frameless always-on-top window that does all the capturing, so the editor can be minimized. The main process answers its `getDisplayMedia` call with the chosen source through `setDisplayMediaRequestHandler` (with `loopback` audio on Windows). It shows the countdown, then becomes the control bar, or stays hidden where it would show up in the recording. `setContentProtection` keeps it and the camera preview (`?view=camera`) out of captures on Windows 10 2004 and later; macOS ScreenCaptureKit and Linux ignore it, which is why the dialog turns them off for whole screen recordings there. The tray icon and global shortcuts (`RECORDING_SHORTCUTS`) send the same commands.
- **Pipeline** (`pipeline.ts`): every track is read with `MediaStreamTrackProcessor`, so each frame and audio chunk comes with its capture time. Chromium stamps video frames and audio with different clocks; each track's offset to `performance.now()` is the smallest delay seen between capture and arrival, which settles during the countdown. `Timeline` maps any moment to recording time without pauses. Video is written at a constant frame rate: a 10 ms timer writes every frame that is due, picking the newest frame captured by then, 80 ms behind real time so slow sources are not cut short; still screens just repeat their last frame. Audio keeps its own timestamps, joined end to end unless there is a real gap. All files share the same zero, so they line up on the timeline, and `planFiles` decides which file gets which audio: the voice goes with the camera, the computer's sound with the screen.
- **Encoding**: Mediabunny encodes with WebCodecs (H.264, VP9 as a fallback; Opus) into fragmented MP4 that is streamed to the main process in pieces (`recorder.write` with byte positions) and written as `.part.mp4`. Screens are captured at the output size so Chromium scales them; an area is cut out of each frame by copying the visible rectangle on the CPU (`cropFrame`), because encoders size themselves from the coded frame and a canvas transform per frame is slow and stalled with SwiftShader. A window that changes size is letterboxed into its first size. If the encoders cannot keep up, frames are dropped rather than queued.
- **Finishing**: FFmpeg copies the video into a regular MP4 with `+faststart` and re-encodes the sound to AAC through `aresample=async`, which also absorbs the small drift between the audio and system clocks. Fragments end at key frames (every 2 seconds), so after a crash `recoverRecordings` finds the `.part` files at the next start and saves what they hold. The editor imports the files and places them on free tracks, the camera over the screen with `pipTransform`, all linked.
- **Safety**: the display is kept awake (`powerSaveBlocker`), recording stops and saves below 1 GB of free space, quitting or closing the editor window saves the recording first, and macOS camera, microphone and screen permissions are checked before anything opens.
- **Recovery**: at the first start, `recoverRecordings` and `recoverVoiceovers` complete what a crash left behind. The editor asks for the result (`recorder.recovered()`) once it is listening, because a message sent when the page loads could arrive before it.

### Voiceovers

Voiceover takes are recorded in the editor window itself, while the timeline plays (`src/renderer/src/store/voiceover.ts`, `engine/voiceover.ts`, `engine/voiceover-worklet.ts`, `src/main/voiceover.ts`, shared helpers in `src/shared/voiceover.ts`).

- **Capture**: the microphone feeds an AudioWorklet in its own AudioContext at the project's sample rate. The worklet mixes to mono, reports levels for the meter, and keeps the last two seconds in a ring, so a take can start on an exact frame even if the message arrives after that frame. MediaRecorder is not used: it cannot start on a given sample and is not lossless. The microphone stays open while Voice > Record is shown (for the meter) and while a take runs, and is shared between them.
- **Sync**: the player gains a recording mode (`player.play(1, { recording: true })`) that plays past the end of the timeline without looping, and exposes its clock (`performanceTimeAt`) and output latency. A take starts on the microphone frame holding the sound made when the narrator sees and hears the start: `captureFrame` maps performance time onto the microphone context's clock through `getOutputTimestamp`, adds the context's processing lead and the track's capture latency, and the player's output latency. The user's Timing setting moves that frame for setups that report their delay wrongly. With an Out point, the end frame is known in advance, so the take is exactly as long as the range. Pausing, moving the playhead or reaching the Out point ends the take at that timeline time.
- **Countdown**: `leadInPlan` starts playback before the take's start so the playhead reaches it as the countdown ends, or waits near the start of the timeline.
- **Files**: samples are encoded as 24-bit PCM and streamed to the main process in pieces of about half a second, which appends them to `<stamp> Voiceover.part.wav` in the recordings folder after a header with zero sizes. Finishing writes the real sizes and renames the file; if the window goes away (closed, crashed or reloaded) the main process does the same with what it has, and `recoverVoiceovers` handles files left by a crash.
- **Placing**: the take is probed and added as one undo step with its media item, on the chosen audio track (overwriting what it covers, like a punch in), or on a new track named Voiceover.

## In-app assistant

The Assistant tab runs a provider loop in the main process (`src/main/assistant`), so API keys never reach the renderer. Tool calls go to the renderer through the same `callTool` path as the connector.

- `settings.ts` stores provider settings in `assistant.json`; keys are encrypted with `safeStorage`. On Linux without a keyring, keys are kept for the session only.
- `anthropic.ts` uses the official SDK's tool runner with streaming, `eager_input_streaming` tools, a cached system prompt and `fallbacks: "default"` on models that take it. Tool errors go back as `is_error` results.
- `openai.ts` speaks OpenAI style chat completions over SSE for OpenAI, Gemini, OpenRouter, Ollama, LM Studio and custom servers. Tool arguments split across chunks are joined, unreadable arguments are answered with an `INVALID_JSON` error instead of being run, and images from tools follow as a user message (retried without them for models that reject images).
- Each session keeps its own history; stopping keeps the finished tool rounds so the next message continues from there. `providers.test.ts` runs both adapters against local mock servers.

## Adding a clip property

1. Add the field to `Clip` in `src/shared/types.ts` and a default in `lib/factory.ts`.
2. Fill it in for older files in `lib/project-io.ts` (the loader keeps only the fields it knows).
3. Add a control in `components/inspector/Inspector.tsx` that changes it through `updateClips` with a coalesce key.
4. Apply it in the preview in `engine/player.ts` (and the compositors if it affects drawing).
5. Apply it in the export in `src/shared/ffmpeg-graph.ts`, with a test.

## Adding an export format

1. Add it to `EXPORT_FORMATS` in `src/shared/export-formats.ts`.
2. Add encoder arguments in `videoCodecArgs` and `audioCodecArgs` in `src/shared/ffmpeg-graph.ts`.
3. Add a case to the integration test.
