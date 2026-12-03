// Hover/focus marquee for single-line text that its cell clips: while the
// pointer is on the owning row or keyboard focus is inside it, a CSS animation
// carries the text to its far edge, and leaving returns it to the start.

import { forwardRef, useCallback, useEffect, useMemo, useRef } from 'react'
import type { FocusEventHandler, HTMLAttributes, PointerEvent, RefObject } from 'react'
import clsx from 'clsx'
import { pointerModality } from './input-modality.ts'
import css from './Marquee.module.css'

/* Overflow this small hides no meaningful tail; travelling for it reads as an
   accidental jitter, so the text stays put. */
const MIN_REVEAL_PX = 8

/* Travel speed: slow enough to read the text as it passes. */
const PX_PER_MS = 0.03

/** Pointer and focus handlers of the row whose hover or focus marquees one text; spread them onto the row. */
export interface HoverMarquee {
  /** Start the travel; touch pointers and text that fits do nothing. */
  readonly onPointerEnter: (event: PointerEvent) => void
  /** Return the text to its start in one step, unless the marquee is held or focused. */
  readonly onPointerLeave: () => void
  /** Start the travel for keyboard focus; focus arriving from a pointer does nothing. */
  readonly onFocus: FocusEventHandler
  /** Return the text to its start in one step, unless the marquee is held or hovered. */
  readonly onBlur: FocusEventHandler
}

/** Options of {@link useHoverMarquee}. */
export interface HoverMarqueeOptions {
  /**
   * Marquee the text while true, whether or not the pointer or keyboard focus is
   * on the row, such as while the row's menu is open.
   */
  readonly hold?: boolean | undefined
}

/**
 * Start the text's travel unless it already marquees: measure how far the text
 * overflows its cell, and hand the stylesheet that distance and the time it
 * takes at the constant speed.
 * @param text - the clipping text element.
 */
function travel(text: HTMLElement): void {
  if (text.dataset.marquee !== undefined) return
  const range = text.scrollWidth - text.clientWidth
  if (range <= MIN_REVEAL_PX) return
  text.style.setProperty('--dsh-marquee-range', `${range}px`)
  text.style.setProperty('--dsh-marquee-duration', `${Math.round(range / PX_PER_MS)}ms`)
  text.dataset.marquee = ''
}

/**
 * Return the text to its resting state: at its start, with the ellipsis and
 * without fades.
 * @param text - the clipping text element.
 */
function rest(text: HTMLElement): void {
  delete text.dataset.marquee
  text.style.removeProperty('--dsh-marquee-range')
  text.style.removeProperty('--dsh-marquee-duration')
}

/**
 * Marquee one-line text wider than its cell while the pointer is on its row or
 * keyboard focus is inside it: the text travels at 30px/s until its far edge is
 * in view, then rests there under the pointer. Overflow of at most 8px stays
 * put. Leaving returns the text to the start in one step, because the resting
 * ellipsis and the narrowed cell would otherwise meet the text while it
 * travelled back. The stylesheet animates the travel and its fades, so the
 * script only measures the overflow once per entry; reduced motion shows the
 * far edge at once.
 * @param text - ref to the clipping text element, a {@link MarqueeText}.
 * @param options - whether the marquee is held without the pointer or focus.
 * @returns stable pointer enter/leave and focus/blur handlers for the row.
 */
export function useHoverMarquee(text: RefObject<HTMLElement | null>, { hold = false }: HoverMarqueeOptions = {}): HoverMarquee {
  const hovered = useRef(false)
  const focused = useRef(false)
  const held = useRef(hold)
  const sync = useCallback((): void => {
    const element = text.current
    if (element === null) return
    if (hovered.current || focused.current || held.current) travel(element)
    else rest(element)
  }, [text])
  useEffect(() => {
    held.current = hold
    sync()
  }, [hold, sync])
  return useMemo(() => ({
    onPointerEnter: (event: PointerEvent): void => {
      if (event.pointerType === 'touch') return
      hovered.current = true
      sync()
    },
    onPointerLeave: (): void => {
      hovered.current = false
      sync()
    },
    onFocus: (): void => {
      if (pointerModality()) return
      focused.current = true
      sync()
    },
    onBlur: (): void => {
      focused.current = false
      sync()
    },
  }), [sync])
}

/** Props of single-line text that a {@link useHoverMarquee} can marquee. */
export type MarqueeTextProps = HTMLAttributes<HTMLSpanElement>

/**
 * Render single-line text that clips with an ellipsis at rest and, while a
 * {@link useHoverMarquee} marquees it (hover or keyboard focus), drops the
 * ellipsis and fades whichever edge still hides text. The children sit in an
 * inner span, which travels.
 */
export const MarqueeText = forwardRef<HTMLSpanElement, MarqueeTextProps>(function MarqueeText({ className, children, ...attributes }, ref) {
  return (
    <span {...attributes} ref={ref} className={clsx(css.text, className)}>
      <span className={css.travel}>{children}</span>
    </span>
  )
})
