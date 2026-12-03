/** The Singularity deployment brand mark for the sidebar and the conversation hero. */

/** Logo served from the web app's public `assets/` folder; desktop serves the same path. */
const LOGO_SRC = '/assets/singularity-logo.png'

/**
 * Render the Singularity brand logo as a raster image. The logo keeps its own
 * colors across themes.
 * @param props.size - square width and height in px (default 24).
 * @param props.className - extra class for layout placement.
 * @returns the logo img (aria-hidden; pair with the brand name for accessibility).
 */
export function SingularityMark({ size = 24, className }: {
  size?: number
  className?: string
}) {
  return <img src={LOGO_SRC} width={size} height={size} className={className} alt="" aria-hidden="true" draggable={false} />
}
