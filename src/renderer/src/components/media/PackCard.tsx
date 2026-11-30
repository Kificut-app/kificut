import { Download, Trash2, X } from 'lucide-react'
import { getPack } from '@shared/packs'
import { cancelPack, installPack, removePack, useLibrary } from '../../store/library'
import { formatBytes } from '../../store/models'
import { confirmDialog } from '../../store/ui'
import { Button, IconButton, cx } from '../ui/controls'

/** Install, progress and removal of one downloadable library of transitions or sounds. */
export function PackCard({ id, compact }: { id: string; compact?: boolean }) {
  const pack = getPack(id)
  const status = useLibrary((s) => s.packs[id])
  if (!pack) return null
  const state = status?.state ?? 'absent'
  const fraction = status && status.total > 0 ? status.received / status.total : 0

  if (state === 'ready') {
    if (!compact) return null
    return (
      <div className="pack-installed">
        <span>
          {pack.name} {pack.version}, {pack.license}
        </span>
        <IconButton
          size="sm"
          tip={`Remove ${pack.name}`}
          onClick={async () => {
            const choice = await confirmDialog({
              title: `Remove ${pack.name}?`,
              message:
                pack.kind === 'transitions'
                  ? 'Projects that use its transitions show a cross dissolve until you install it again.'
                  : 'Sounds already on a timeline stay, because they were copied to Documents/Kificut/Sounds.',
              buttons: [
                { id: 'cancel', label: 'Cancel' },
                { id: 'remove', label: 'Remove', danger: true, primary: true }
              ]
            })
            if (choice === 'remove') removePack(id)
          }}
        >
          <Trash2 size={13} />
        </IconButton>
      </div>
    )
  }

  return (
    <div className={cx('pack-card', state === 'error' && 'is-error')}>
      <div className="pack-card__head">
        <strong>{pack.name}</strong>
        <span>{pack.contents}</span>
      </div>
      <p>{pack.description}</p>
      <p className="pack-card__meta">
        {formatBytes(pack.size)} download · {pack.license} ·{' '}
        <button
          type="button"
          className="link-button"
          onClick={() => window.kificut.shell.openExternal(pack.homepage)}
        >
          {pack.homepage.replace(/^https:\/\//, '')}
        </button>
      </p>
      {state === 'downloading' || state === 'installing' ? (
        <div className="pack-card__progress">
          <div className={cx('progress', state === 'installing' && 'progress--busy')}>
            <span style={{ width: `${Math.round((state === 'installing' ? 1 : fraction) * 100)}%` }} />
          </div>
          <span>{state === 'installing' ? 'Installing' : `${Math.round(fraction * 100)}%`}</span>
          {state === 'downloading' && (
            <IconButton size="sm" tip="Cancel" onClick={() => cancelPack(id)}>
              <X size={13} />
            </IconButton>
          )}
        </div>
      ) : (
        <>
          {state === 'error' && <p className="pack-card__error">{status?.error}</p>}
          <Button size="sm" variant="primary" icon={<Download size={14} />} onClick={() => installPack(id)}>
            {state === 'error' ? 'Try Again' : 'Download'}
          </Button>
        </>
      )}
    </div>
  )
}
