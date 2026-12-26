/** The Singularity deployment brand mark for the sidebar and the conversation hero. */

import clsx from 'clsx'
import css from './SingularityMark.module.css'

/**
 * Logos served from the web app's public `assets/` folder; desktop serves the
 * same paths. Both theme variants carry the same artwork, which fills its square.
 */
const LOGO_LIGHT_SRC = '/assets/singularity-logo-light.png'
const LOGO_DARK_SRC = '/assets/singularity-logo.png'

/**
 * Render the Singularity brand logo as a raster image, one file per theme.
 * @param props.size - square width and height in px (default 24).
 * @param props.className - extra class for layout placement.
 * @returns the theme-selected logo image (aria-hidden; pair with the brand name for accessibility).
 */
export function SingularityMark({ size = 24, className }: {
  size?: number
  className?: string
}) {
  return (
    <>
      <img src={LOGO_LIGHT_SRC} width={size} height={size} className={clsx(css.light, className)} alt="" aria-hidden="true" draggable={false} />
      <img src={LOGO_DARK_SRC} width={size} height={size} className={clsx(css.dark, className)} alt="" aria-hidden="true" draggable={false} />
    </>
  )
}
