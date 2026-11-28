/** The AI Ops deployment brand mark for brand slots (sidebar, hero). */

/** Square viewBox of the mark (width and height in user units). */
const AI_OPS_VIEWBOX = 24

/** The bolt glyph from the AI Ops brand mark, in its 24-unit stroke vocabulary. */
const AI_OPS_BOLT_PATH = 'M13 10V3L4 14h7v7l9-11h-7z'

/** Brand colors of the AI Ops mark: white glyph on the brand-blue square. */
const AI_OPS_BLUE = '#2563EB'
const AI_OPS_WHITE = '#FFFFFF'

/**
 * Render the AI Ops brand mark: the bolt glyph centered on the brand-blue
 * rounded square, matching the reference proportions (the glyph spans about
 * 56% of the box). Fixed brand colors on purpose — a brand mark keeps its
 * identity across themes, unlike theme-reactive interface icons.
 * @param props.size - square width and height in px (default 24).
 * @param props.className - extra class for layout placement.
 * @returns the mark svg (aria-hidden; pair with the brand name for accessibility).
 */
export function AiOpsMark({ size = 24, className }: { size?: number; className?: string }) {
  // The glyph keeps its native 24-unit stroke vocabulary and is scaled into
  // the centered middle of the square, so the stroke weight scales with it.
  const glyph = AI_OPS_VIEWBOX * 0.56
  const inset = (AI_OPS_VIEWBOX - glyph) / 2
  return (
    <svg
      width={size}
      height={size}
      className={className}
      viewBox={`0 0 ${AI_OPS_VIEWBOX} ${AI_OPS_VIEWBOX}`}
      fill="none"
      aria-hidden="true"
    >
      <rect width={AI_OPS_VIEWBOX} height={AI_OPS_VIEWBOX} rx={8} fill={AI_OPS_BLUE} />
      <g transform={`translate(${inset} ${inset}) scale(${glyph / AI_OPS_VIEWBOX})`}>
        <path
          d={AI_OPS_BOLT_PATH}
          stroke={AI_OPS_WHITE}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  )
}
