/** The Singularity deployment brand mark for the conversation hero. */

import { useId } from 'react'
import type { CSSProperties } from 'react'
import css from './SingularityMark.module.css'

/** Square viewBox of the mark (width and height in user units). */
const SINGULARITY_VIEWBOX = 64
const CENTER = SINGULARITY_VIEWBOX / 2

/** Brand colors of the Singularity mark: blue orbits and nucleus, red electrons. */
const SINGULARITY_BLUE = '#3B82F6'
const SINGULARITY_BLUE_HIGHLIGHT = '#93C5FD'
const SINGULARITY_BLUE_SHADE = '#2563EB'
const SINGULARITY_RED = '#EF4444'
const SINGULARITY_RED_HIGHLIGHT = '#FCA5A5'

/** Radii of an orbit band's outer edge, and of the inner edge that is shifted to vary the band's width. */
const BAND = { rx: 29, ry: 11.6, innerRx: 26.6, innerRy: 9, innerShift: 1.1 }

/** Electron diameter in user units. */
const ELECTRON = 6

/**
 * Orbit tilts about the nucleus, 120 degrees apart. The electrons share one
 * period and one phase, so they keep three-fold symmetry: all reach their
 * orbit tips together and all pass closest to the nucleus together.
 */
const ORBIT_TILTS: readonly number[] = [270, 30, 150]

/** One revolution in seconds. */
const PERIOD = 6

/** Electron resting position in percent of the orbit; 0 is the orbit tip. */
const START = 0

/**
 * Closed ellipse outline for a path `d` attribute.
 * @param rx - horizontal radius.
 * @param ry - vertical radius.
 * @param cy - vertical center.
 * @returns the two-arc subpath.
 */
function ellipsePath(rx: number, ry: number, cy: number): string {
  return `M${CENTER - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0Z`
}

/** One orbit band: the outer ellipse with the shifted inner ellipse cut out by the even-odd rule. */
const BAND_PATH = ellipsePath(BAND.rx, BAND.ry, CENTER)
  + ellipsePath(BAND.innerRx, BAND.innerRy, CENTER + BAND.innerShift)

/**
 * Render the Singularity brand mark: a blue atom with three red electrons.
 * The brand colors are fixed, so the mark keeps its identity across themes.
 *
 * The plain mark is flat and still, which stays crisp at icon sizes. With
 * `animated`, the electrons travel their orbits with a soft glow around a
 * shaded, pulsing nucleus; under `prefers-reduced-motion: reduce` they rest
 * at the orbit tips and the halo stays still.
 * @param props.size - square width and height in px (default 24).
 * @param props.animated - render the moving, shaded variant (default false).
 * @param props.className - extra class for layout placement.
 * @returns the mark svg (aria-hidden; pair with the brand name for accessibility).
 */
export function SingularityMark({ size = 24, animated = false, className }: {
  size?: number
  animated?: boolean
  className?: string
}) {
  const nucleusFill = `${useId()}-nucleus`
  return (
    <svg
      width={size}
      height={size}
      className={className}
      viewBox={`0 0 ${SINGULARITY_VIEWBOX} ${SINGULARITY_VIEWBOX}`}
      fill="none"
      overflow="visible"
      aria-hidden="true"
    >
      {animated && (
        <defs>
          <radialGradient id={nucleusFill} cx="36%" cy="32%" r="78%">
            <stop offset="0" stopColor={SINGULARITY_BLUE_HIGHLIGHT} />
            <stop offset="0.5" stopColor={SINGULARITY_BLUE} />
            <stop offset="1" stopColor={SINGULARITY_BLUE_SHADE} />
          </radialGradient>
        </defs>
      )}
      {ORBIT_TILTS.map(tilt => (
        <path
          key={tilt}
          transform={`rotate(${tilt} ${CENTER} ${CENTER})`}
          d={BAND_PATH}
          fill={SINGULARITY_BLUE}
          fillRule="evenodd"
        />
      ))}
      {animated && <circle className={css.halo} cx={CENTER} cy={CENTER} r={11} fill={SINGULARITY_BLUE} />}
      <circle cx={CENTER} cy={CENTER} r={7} fill={animated ? `url(#${nucleusFill})` : SINGULARITY_BLUE} />
      {ORBIT_TILTS.map((tilt) => {
        // The electron rides the middle of the band; a zero-length round-capped dash renders it.
        const track = {
          cx: CENTER,
          cy: CENTER + BAND.innerShift / 2,
          rx: (BAND.rx + BAND.innerRx) / 2,
          ry: (BAND.ry + BAND.innerRy) / 2,
          pathLength: 100,
          strokeLinecap: 'round' as const,
          strokeDasharray: '0 100',
          className: animated ? css.moving : css.resting,
          style: { '--singularity-offset': -START, animationDuration: `${PERIOD}s` } as CSSProperties,
        }
        return (
          <g key={tilt} transform={`rotate(${tilt} ${CENTER} ${CENTER})`}>
            {animated && <ellipse {...track} stroke={SINGULARITY_RED} strokeWidth={ELECTRON + 4} opacity={0.22} />}
            <ellipse {...track} stroke={SINGULARITY_RED} strokeWidth={animated ? ELECTRON : ELECTRON + 1.5} />
            {animated && <ellipse {...track} stroke={SINGULARITY_RED_HIGHLIGHT} strokeWidth={ELECTRON / 3} />}
          </g>
        )
      })}
    </svg>
  )
}
