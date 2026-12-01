import { useEffect, useRef, useState } from 'react'
import { Circle, FolderOpen, Mic, Square, X } from 'lucide-react'
import { formatClock } from '@shared/recording'
import { toDecibels } from '@shared/voiceover'
import { useEditor } from '../../store/editor'
import {
  cancelVoiceover,
  hasInOut,
  onMicLevel,
  recordingTrack,
  stopVoiceover,
  toggleVoiceover,
  updateVoiceoverSettings,
  useMicrophone,
  useVoiceover,
  useVoiceoverSettings
} from '../../store/voiceover'
import { Button, Select, Slider, Switch, cx } from '../ui/controls'

/* The Record side of the Voice tab: records a voiceover while the timeline plays. */

const FLOOR_DB = -60
const SCALE = [-48, -24, -12, -6, 0]
/** Peaks at or above this are probably clipped. */
const CLIP_DB = -1

function position(db: number): number {
  return Math.max(0, Math.min(100, ((db - FLOOR_DB) / -FLOOR_DB) * 100))
}

/**
 * Peak meter for the microphone, in dBFS. It moves through refs on every level message rather than
 * through React state, so the panel does not render 47 times a second.
 */
function MicMeter({ live }: { live: boolean }) {
  const fill = useRef<HTMLSpanElement>(null)
  const hold = useRef<HTMLSpanElement>(null)
  const clip = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    let shown = FLOOR_DB
    let held = FLOOR_DB
    let heldAt = 0
    let clippedAt = -Infinity
    const show = (peak: number) => {
      const now = performance.now()
      const db = toDecibels(peak)
      shown = db > shown ? db : Math.max(db, shown - 1.5)
      if (db >= held || now - heldAt > 1200) {
        held = db
        heldAt = now
      }
      if (db >= CLIP_DB) clippedAt = now
      if (fill.current) fill.current.style.clipPath = `inset(0 ${100 - position(shown)}% 0 0)`
      if (hold.current) {
        hold.current.style.left = `${position(held)}%`
        hold.current.style.opacity = held > FLOOR_DB ? '1' : '0'
      }
      clip.current?.classList.toggle('is-on', now - clippedAt < 2000)
    }
    show(0)
    return onMicLevel(show)
  }, [])

  return (
    <div className={cx('vo-meter', !live && 'is-off')} aria-label="Microphone level">
      <div className="vo-meter__track">
        <span ref={fill} className="vo-meter__fill" />
        <span ref={hold} className="vo-meter__hold" />
      </div>
      <span ref={clip} className="vo-meter__clip" data-tip="Too loud: the sound is cut off at the top">
        CLIP
      </span>
      <div className="vo-meter__scale" aria-hidden="true">
        {SCALE.map((db) => (
          <span key={db} style={{ left: `${position(db)}%` }}>
            {db}
          </span>
        ))}
      </div>
    </div>
  )
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="vo-row">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      {children}
    </div>
  )
}

export function RecordVoice() {
  useMicrophone()
  const settings = useVoiceoverSettings()
  const phase = useVoiceover((s) => s.phase)
  const countdown = useVoiceover((s) => s.countdown)
  const elapsed = useVoiceover((s) => s.elapsed)
  const stopAt = useVoiceover((s) => s.stopAt)
  const micOpen = useVoiceover((s) => s.micOpen)
  const micError = useVoiceover((s) => s.micError)
  const project = useEditor((s) => s.project!)
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const busy = phase !== 'idle'

  useEffect(() => {
    const refresh = () => void navigator.mediaDevices.enumerateDevices().then(setDevices)
    refresh()
    navigator.mediaDevices.addEventListener('devicechange', refresh)
    return () => navigator.mediaDevices.removeEventListener('devicechange', refresh)
    // Device names appear once the microphone is open.
  }, [micOpen])

  // 'default' and 'communications' stand for other entries of the list; "System default" covers them.
  const mics = devices.filter(
    (d) =>
      d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications'
  )
  const deviceId = mics.some((m) => m.deviceId === settings.deviceId) ? settings.deviceId! : ''
  const audioTracks = project.tracks.filter((t) => t.kind === 'audio' && !t.locked)
  const track = recordingTrack(project, settings.track) ?? 'new'
  const inOut = hasInOut(project)

  return (
    <div className="voice vo">
      <label className="field-label">Microphone</label>
      <Select<string>
        value={deviceId}
        disabled={busy}
        onChange={(id) => updateVoiceoverSettings({ deviceId: id || null })}
        options={[
          { value: '', label: 'System default' },
          ...mics.map((m, i) => ({ value: m.deviceId, label: m.label || `Microphone ${i + 1}` }))
        ]}
      />
      <MicMeter live={micOpen} />
      {micError ? (
        <p className="vo__error">{micError}</p>
      ) : (
        <p className="vo__hint">Speak as you will in the take. Loud parts should peak around -12 to -6.</p>
      )}

      <div className="vo__take">
        {phase === 'idle' && (
          <Button
            variant="primary"
            className="vo__record"
            icon={<Circle size={11} fill="currentColor" />}
            disabled={!!micError && !micOpen}
            onClick={() => toggleVoiceover()}
            tip="Record voiceover|R"
          >
            Record Voiceover
          </Button>
        )}
        {(phase === 'preparing' || phase === 'countdown') && (
          <>
            <div className="vo__status">
              {phase === 'preparing' ? 'Getting ready' : `Recording in ${countdown}`}
            </div>
            <Button icon={<X size={13} />} onClick={cancelVoiceover}>
              Cancel
            </Button>
          </>
        )}
        {phase === 'recording' && (
          <>
            <div className="vo__status is-live">
              <span className="vo__dot" />
              {formatClock(elapsed)}
              {stopAt !== null && <small>Stops at the Out point</small>}
            </div>
            <Button
              variant="primary"
              className="vo__stop"
              icon={<Square size={11} fill="currentColor" />}
              onClick={stopVoiceover}
              tip="Stop and keep the take|Space"
            >
              Stop
            </Button>
            <Button variant="ghost" onClick={cancelVoiceover} tip="Stop and throw the take away">
              Discard
            </Button>
          </>
        )}
        {phase === 'saving' && <div className="vo__status">Saving the take</div>}
      </div>

      <h4 className="voice__heading vo__heading">Take</h4>
      <Row
        label="Record to"
        hint={track === 'new' ? undefined : 'Recording over a clip on this track replaces that part.'}
      >
        <Select<string>
          value={track}
          disabled={busy}
          onChange={(value) => updateVoiceoverSettings({ track: value })}
          options={[
            ...audioTracks.map((t) => ({ value: t.id, label: t.name })),
            { value: 'new', label: 'New track' }
          ]}
        />
      </Row>
      <Row
        label="Record from In to Out"
        hint={
          inOut ? 'Starts at the In point and stops at the Out point.' : 'Set In and Out points with I and O.'
        }
      >
        <Switch
          checked={settings.range === 'in-out' && inOut}
          disabled={busy || !inOut}
          onChange={(v) => updateVoiceoverSettings({ range: v ? 'in-out' : 'playhead' })}
        />
      </Row>
      <Row label="Countdown">
        <Select<string>
          value={String(settings.countdown)}
          disabled={busy}
          onChange={(v) => updateVoiceoverSettings({ countdown: Number(v) })}
          options={[
            { value: '0', label: 'None' },
            { value: '3', label: '3 seconds' },
            { value: '5', label: '5 seconds' },
            { value: '10', label: '10 seconds' }
          ]}
        />
      </Row>
      <Row label="Play the lead-in" hint="The timeline plays during the countdown, so you come in on cue.">
        <Switch
          checked={settings.leadIn}
          disabled={busy || settings.countdown === 0}
          onChange={(v) => updateVoiceoverSettings({ leadIn: v })}
        />
      </Row>
      <Row
        label="Hear the project"
        hint="Use headphones, or the microphone picks it up. Off mutes the project while recording."
      >
        <Switch
          checked={settings.hearProject}
          disabled={busy}
          onChange={(v) => updateVoiceoverSettings({ hearProject: v })}
        />
      </Row>

      <h4 className="voice__heading vo__heading">Microphone clean up</h4>
      <Row label="Reduce background noise">
        <Switch
          checked={settings.noiseSuppression}
          disabled={busy}
          onChange={(v) => updateVoiceoverSettings({ noiseSuppression: v })}
        />
      </Row>
      <Row
        label="Remove echo from speakers"
        hint="Only needed without headphones. It colours the voice a little."
      >
        <Switch
          checked={settings.echoCancellation}
          disabled={busy}
          onChange={(v) => updateVoiceoverSettings({ echoCancellation: v })}
        />
      </Row>
      <Row label="Even out the volume" hint="Off keeps your own dynamics.">
        <Switch
          checked={settings.autoGainControl}
          disabled={busy}
          onChange={(v) => updateVoiceoverSettings({ autoGainControl: v })}
        />
      </Row>

      <h4 className="voice__heading vo__heading">Sync</h4>
      <label className="field-label vo__timing">
        Timing
        <span className="voice__value">
          {settings.syncOffset === 0
            ? 'Automatic'
            : `${Math.abs(settings.syncOffset)} ms ${settings.syncOffset < 0 ? 'earlier' : 'later'}`}
        </span>
      </label>
      <Slider
        value={settings.syncOffset}
        min={-300}
        max={300}
        step={10}
        reset={0}
        disabled={busy}
        onChange={(syncOffset) => updateVoiceoverSettings({ syncOffset })}
      />
      <p className="vo__hint">
        Kificut makes up for the delay of your microphone and speakers. If your voice still lands after the
        picture, move takes earlier. Bluetooth headphones often need 150 to 250 ms. Double click to reset.
      </p>

      <div className="vo__note">
        <Mic size={12} />
        <span>Takes are saved as WAV files in Documents/Kificut/Recordings.</span>
        <Button
          size="sm"
          variant="ghost"
          icon={<FolderOpen size={13} />}
          tip="Open the recordings folder"
          onClick={() => void window.kificut.recorder.reveal()}
        />
      </div>
    </div>
  )
}
