/**
 * Light/dark toggle in the conversation header corner, ahead of the right
 * panel's expand button. Each press writes the theme preference to the other
 * colour scheme; the resolved active scheme picks the glyph and the action.
 */
import { Button, IconDarkOutlineMedium, IconLightOutlineMedium, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ThemePreference, ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'
import css from './ExpandButton.module.css'

/** Copy keys the host dictionary provides for the toggle. */
export type ThemeToggleKey = 'header.theme.toDark' | 'header.theme.toLight'

/** Injected business face: the observed theme snapshot and the preference write. */
export interface ThemeToggleInjected {
  hooks: { theme: HostObservable<ThemeSnapshot> }
  /** Write the theme preference. */
  setTheme: (id: ThemePreference) => void
}

/** Full component props: the host's copy seat and the injected face. */
export type ThemeToggleComponentProps = { t: (key: ThemeToggleKey) => string } & InjectFace<ThemeToggleInjected>

/**
 * Render the colour-scheme toggle.
 * @param props - copy seat and injected face.
 * @returns the toggle button.
 */
export function ThemeToggle({ t, useTheme, setTheme }: ThemeToggleComponentProps) {
  const scheme = useTheme(snapshot => snapshot.active.colorScheme)
  const toDark = scheme === 'light'
  const label = t(toDark ? 'header.theme.toDark' : 'header.theme.toLight')
  return (
    <Tooltip label={label} side="bottom" delayMs={500}>
      <Button size="sm" className={css.button} aria-label={label} data-theme-toggle="" onClick={() => { setTheme(toDark ? 'dark' : 'light') }}>
        {toDark ? <IconDarkOutlineMedium /> : <IconLightOutlineMedium />}
      </Button>
    </Tooltip>
  )
}
