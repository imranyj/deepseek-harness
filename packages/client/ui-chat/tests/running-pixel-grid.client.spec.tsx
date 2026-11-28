// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { RunningPixelGrid } from '../src/client/chat/RunningPixelGrid.tsx'

afterEach(cleanup)

describe('RunningPixelGrid', () => {
  it('renders nine decorative cells in a fixed grid without inline styles', () => {
    const view = render(<RunningPixelGrid />)
    const icon = view.container.firstElementChild!
    expect(icon.tagName).toBe('SPAN')
    expect(icon.getAttribute('aria-hidden')).toBe('true')
    const grid = icon.firstElementChild!
    expect(grid.tagName).toBe('SPAN')
    expect(grid.children).toHaveLength(9)
    for (const cell of Array.from(grid.children)) {
      expect(cell.tagName).toBe('SPAN')
    }
    expect(view.container.querySelector('[style]')).toBeNull()
  })

  it('animates the chevron wavefront gated behind reduced motion and forced colors', () => {
    const sheet = readFileSync(resolve(import.meta.dirname, '../src/client/chat/ChatView.module.css'), 'utf8')
    const animationBlock = sheet.match(/@media \(prefers-reduced-motion: no-preference\) and \(forced-colors: none\) \{[\s\S]*?\n\}/)
    expect(animationBlock).not.toBeNull()
    expect(animationBlock![0]).toContain('animation: running-pixel-on 650ms')
    // The chevron wavefront: middle row leads, columns trail by 90ms.
    expect(animationBlock![0]).toContain('nth-child(1) { animation-delay: 90ms; }')
    expect(animationBlock![0]).toContain('nth-child(3) { animation-delay: 270ms; }')
    const pulse = sheet.match(/@keyframes running-pixel-on \{[\s\S]*?\n\}/)
    expect(pulse![0]).toContain('opacity: 0.15')
    expect(pulse![0]).toContain('opacity: 0.75')
    // Cells rest at the dim state outside the animation gates.
    expect(sheet).toMatch(/\.runningGridCell \{\n  width: 4px;\n  height: 4px;\n  border-radius: 1px;/)
    expect(sheet).toMatch(/background: currentColor;\n  opacity: 0.15;\n\}/)
  })
})
