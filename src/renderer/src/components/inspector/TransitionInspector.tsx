import { useMemo } from 'react'
import { Trash2 } from 'lucide-react'
import type { Project } from '@shared/types'
import {
  BUILTIN_TRANSITIONS,
  isLibraryTransition,
  MIN_TRANSITION_DURATION,
  resolveTransitions,
  type TransitionParamDef,
  type TransitionParamValue
} from '@shared/transitions'
import type { TransitionSelection } from '../../store/editor'
import { transitionInfo, transitionName, useLibrary } from '../../store/library'
import {
  maxTransitionDuration,
  removeTransition,
  setTransition,
  transitionAt,
  updateTransition
} from '../../store/transitions'
import { hexToRgb } from '../../engine/compositor'
import { Button, ColorField, NumberField, Select, Switch } from '../ui/controls'
import { PackCard } from '../media/PackCard'
import { Row, Section, SliderRow } from './parts'

function toHex(value: number[]): string {
  return `#${value
    .slice(0, 3)
    .map((v) =>
      Math.round(Math.min(1, Math.max(0, v)) * 255)
        .toString(16)
        .padStart(2, '0')
    )
    .join('')}`
}

function sameValue(a: TransitionParamValue, b: TransitionParamValue): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function TransitionInspector({
  project,
  selected
}: {
  project: Project
  selected: TransitionSelection
}) {
  const clip = project.clips.find((c) => c.id === selected.clipId)
  const transition = transitionAt(clip, selected.edge)
  const library = useLibrary((s) => s.transitions)
  const libraryReady = useLibrary((s) => s.packs['gl-transitions']?.state === 'ready')
  const resolved = useMemo(
    () =>
      resolveTransitions(project).find(
        (t) => t.owner.clipId === selected.clipId && t.owner.edge === selected.edge
      ),
    [project, selected]
  )
  const options = useMemo(() => {
    const list = BUILTIN_TRANSITIONS.map((t) => ({ value: t.id, label: t.name, group: t.category }))
    const extra = [...library.values()]
      .map((t) => ({ value: t.info.id, label: t.info.name, group: 'GL Transitions' }))
      .sort((a, b) => a.label.localeCompare(b.label))
    return [...list, ...extra]
  }, [library])

  if (!clip || !transition) return null
  const info = transitionInfo(transition.type)
  const missing = !info
  const typeOptions = missing
    ? [{ value: transition.type, label: `${transitionName(transition.type)} (not installed)` }, ...options]
    : options
  const max = maxTransitionDuration(project, clip, selected.edge)
  const fps = project.settings.fps
  const edit = (recipe: Parameters<typeof updateTransition>[2], key?: string) =>
    updateTransition(selected.clipId, selected.edge, recipe, key)
  const setParam = (key: string, value: TransitionParamValue, def: TransitionParamDef) =>
    edit((t) => {
      const params = { ...(t.params ?? {}) }
      if (sameValue(value, def.default)) delete params[key]
      else params[key] = value
      t.params = Object.keys(params).length ? params : undefined
    }, `transition.${key}`)
  const where = resolved
    ? resolved.from && resolved.to
      ? `Between ${resolved.from.name} and ${resolved.to.name}`
      : resolved.to
        ? `${resolved.to.name} comes in`
        : `${resolved.from?.name ?? 'The clip'} goes out`
    : 'The clips are too short for this transition to run.'

  return (
    <div className="clip-inspector">
      <div className="clip-inspector__head">
        <span className="kind-dot kind-dot--transition" />
        <span className="clip-inspector__title">{transitionName(transition.type)}</span>
        <span className="clip-inspector__kind">Transition</span>
      </div>
      <div className="clip-inspector__source">{where}</div>

      <Section title="Transition">
        <Row label="Type">
          <Select<string>
            value={transition.type}
            options={typeOptions}
            onChange={(type) => setTransition(selected.clipId, selected.edge, type, transition.duration)}
          />
        </Row>
        <Row label="Duration">
          <NumberField
            value={transition.duration}
            min={MIN_TRANSITION_DURATION}
            max={max}
            step={1 / fps}
            precision={2}
            suffix="s"
            onChange={(duration) =>
              edit((t) => void (t.duration = Math.round(duration * fps) / fps), 'transition.duration')
            }
          />
        </Row>
        {info?.description && <p className="transition-inspector__about">{info.description}</p>}
        {info?.source === 'library' && (
          <p className="transition-inspector__credit">
            By {info.author || 'unknown'}, {info.license || 'MIT'} license, from GL Transitions.
          </p>
        )}
      </Section>

      {missing && isLibraryTransition(transition.type) && !libraryReady && (
        <div className="transition-inspector__missing">
          <p>
            This transition comes from GL Transitions. Until it is installed it plays as a cross dissolve.
          </p>
          <PackCard id="gl-transitions" />
        </div>
      )}

      {info && Object.keys(info.params).length > 0 && (
        <Section
          title="Settings"
          onReset={transition.params ? () => edit((t) => void (t.params = undefined)) : undefined}
        >
          {Object.entries(info.params).map(([key, def]) => (
            <ParamControl
              key={key}
              name={key}
              def={def}
              value={transition.params?.[key] ?? def.default}
              onChange={(value) => setParam(key, value, def)}
            />
          ))}
        </Section>
      )}

      <div className="clip-inspector__actions">
        <Button
          size="sm"
          variant="ghost"
          icon={<Trash2 size={14} />}
          onClick={() => removeTransition(selected.clipId, selected.edge)}
        >
          Remove Transition
        </Button>
      </div>
    </div>
  )
}

function ParamControl({
  name,
  def,
  value,
  onChange
}: {
  name: string
  def: TransitionParamDef
  value: TransitionParamValue
  onChange: (value: TransitionParamValue) => void
}) {
  const label = def.label ?? name
  if (def.options) {
    const index = Math.max(
      0,
      def.options.findIndex((o) => sameValue(o.value, value))
    )
    return (
      <Row label={label}>
        <Select<number>
          value={index}
          options={def.options.map((o, i) => ({ value: i, label: o.label }))}
          onChange={(i) => onChange(def.options![i].value)}
        />
      </Row>
    )
  }
  if (def.type === 'bool') {
    return (
      <Row label={label}>
        <Switch checked={Boolean(value)} onChange={onChange} label={label} />
      </Row>
    )
  }
  if (def.color && Array.isArray(value)) {
    return (
      <Row label={label}>
        <ColorField
          value={toHex(value)}
          onChange={(hex) => {
            const rgb = hexToRgb(hex)
            onChange(value.length > 3 ? [...rgb, value[3]] : rgb)
          }}
        />
      </Row>
    )
  }
  if ((def.type === 'float' || def.type === 'int') && typeof value === 'number') {
    const step = def.step ?? (def.type === 'int' ? 1 : 0.01)
    if (def.min !== undefined && def.max !== undefined) {
      return (
        <SliderRow
          label={label}
          value={value}
          min={def.min}
          max={def.max}
          step={step}
          precision={def.type === 'int' || step >= 1 ? 0 : 2}
          reset={Number(def.default)}
          onChange={(v) => onChange(def.type === 'int' ? Math.round(v) : v)}
        />
      )
    }
    return (
      <Row label={label}>
        <NumberField
          value={value}
          step={step}
          precision={def.type === 'int' ? 0 : 2}
          onChange={(v) => onChange(def.type === 'int' ? Math.round(v) : v)}
        />
      </Row>
    )
  }
  if (Array.isArray(value)) {
    const integer = def.type.startsWith('i')
    return (
      <Row label={label}>
        <div className="transition-inspector__vector">
          {value.map((component, i) => (
            <NumberField
              key={i}
              value={component}
              min={def.min}
              max={def.max}
              step={def.step ?? (integer ? 1 : 0.01)}
              precision={integer ? 0 : 2}
              label={'xyzw'[i]}
              onChange={(v) => onChange(value.map((c, j) => (j === i ? (integer ? Math.round(v) : v) : c)))}
            />
          ))}
        </div>
      </Row>
    )
  }
  return null
}
