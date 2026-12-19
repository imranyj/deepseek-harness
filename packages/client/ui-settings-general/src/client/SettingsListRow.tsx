/** The panel-list Settings entry: a navigation row opening the shell-owned settings panel. */
import clsx from 'clsx'
import { IconSettingsOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ShortcutCatalogEntry } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { createSettingsShellStore } from './shell-store.ts'
import css from './SettingsListRow.module.css'

/** Registrant-private injected share of the panel-list row: the effective Settings key presentation. */
export type SettingsListRowInjected = {
  hooks: {
    /** Effective command presentation, shared with the reference. */
    shortcuts: HostObservable<readonly ShortcutCatalogEntry[]>
  }
}

/** Full component props of the panel-list Settings entry. */
export type SettingsListRowProps =
  PropsRuntime<'sidebar.panellist.settings'>
  & PropsStore<ReturnType<typeof createSettingsShellStore>>
  & InjectFace<SettingsListRowInjected>
  & PropsLocale<'settings'>

/**
 * Render the panel-list Settings row: a twin of the shell's panel rows that
 * opens the settings panel. The wide column shows the labeled row; the rail
 * shows the icon only with the label as its tooltip.
 * @param props - column state, shell store, shortcuts hook, and the locale seat.
 * @returns the Settings row element.
 */
export function SettingsListRow({ wide, useStore, actions, useShortcuts, t }: SettingsListRowProps) {
  const { open } = useStore(state => state)
  const shortcut = useShortcuts(rows => rows.find(row => row.id === 'settings.open'))
  return (
    <Tooltip label={t('trigger')} shortcutKeys={shortcut?.keys} delayMs={500} disabled={wide}>
      <button
        type="button"
        className={clsx(css.row, wide && css.wide)}
        aria-label={t('trigger')}
        aria-keyshortcuts={shortcut?.aria}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => { actions.open() }}
      >
        <span className={css.glyph} aria-hidden="true">
          <IconSettingsOutlineRegular size={wide ? 16 : 18} />
        </span>
        {wide && <span className={css.title}>{t('trigger')}</span>}
      </button>
    </Tooltip>
  )
}
