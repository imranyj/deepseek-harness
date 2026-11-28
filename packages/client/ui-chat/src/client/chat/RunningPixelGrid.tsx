/** Pixel-grid wavefront indicator for the running Chat status. */
import css from './ChatView.module.css'

/** Cell count of the square grid. */
const GRID_CELLS = 9

/**
 * Render the decorative running indicator: a 3×3 pixel grid whose cells light
 * up in a chevron wavefront — the middle row leads, the sides follow, and
 * each column trails the last by 90ms, so two fronts are always in flight.
 * The stylesheet's reduced-motion and forced-colors gates freeze the grid to
 * its dim state.
 * @returns the animated pixel-grid icon.
 */
export function RunningPixelGrid() {
  return (
    <span className={css.runningIcon} aria-hidden="true">
      <span className={css.runningGrid}>
        {Array.from({ length: GRID_CELLS }, (_, index) => (
          <span key={index} className={css.runningGridCell} />
        ))}
      </span>
    </span>
  )
}
