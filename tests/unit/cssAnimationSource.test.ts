import { describe, expect, it } from 'vitest'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { cssAnimationSource, editCssAnimation } from '../../src/renderer/documentFiles/html/cssAnimationSource'

function locate(css: string) {
  const source = '<style>' + css + '</style><p>33% 2s</p>'
  const motion = cssAnimationSource(new HtmlSourceAnalysis(source), {
    name: 'turn', duration: 2000, selector: '.card', offsets: [0, .33, .66, 1],
  })
  return { source, motion }
}

describe('editing a picked CSS animation', () => {
  it('moves just the requested frame and first time, keeping delay and neighboring animations', () => {
    const { source, motion } = locate('@keyframes turn { from {opacity:1} 33%, 66% {opacity:0} to {opacity:1} }' +
      '.card { animation: 2 steps(3) 2s turn 2s; } .other { animation: 2s other }')
    expect(editCssAnimation(source, motion, '3', [40, 66])).toBe(source.replace('33%,', '40%,').replace('2s turn', '3s turn'))
    expect(() => editCssAnimation(source, motion, '3', [66, 66])).toThrow(/相邻/)
  })

  it('retains units and leaves a timed delay alone when the duration is computed', () => {
    const { source, motion } = locate('.card { animation-duration: 2000ms; animation-delay: 120ms }')
    expect(editCssAnimation(source, motion, '0.8', [])).toBe(source.replace('2000ms', '800ms'))
    expect(locate('.card { animation: turn var(--d) 2s }').motion.time).toBeUndefined()
  })

  it('does not edit competing owners or a percentage absent from the running effect', () => {
    const css = '@keyframes turn{33% { opacity: 0 }} .card { animation: turn 2s }'
    const { motion } = locate(css + '@media screen {' + css + '}')
    expect(motion.time).toBeUndefined()
    expect(motion.points).toEqual([])
    expect(locate(css.replace('33%', '78%')).motion.points).toEqual([])
  })
})
