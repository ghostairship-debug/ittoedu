import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ColorInput } from '@/renderer/ui/ColorInput'
import { createChartData } from '@/shared/nativeChartData'
import { changeChartType } from '@/shared/nativeChartOperations'
import { buildNativeChartSvg } from '@/shared/nativeChartSvg'
import { buildNativeChartView } from '@/shared/nativeChartView'

afterEach(cleanup)
it('does not paint zero-value sectors across a full circle', () => {
  const chart = changeChartType(createChartData(), 'pie')
  chart.series[0]!.points.forEach((point, index) => { point.value = index === 0 ? 100 : 0 })
  const wrap = document.createElement('div')
  wrap.innerHTML = buildNativeChartSvg(chart, 600, 400)
  expect(wrap.querySelectorAll('path')).toHaveLength(1)
})
describe('Native authoring appearance', () => {
  it('Escape cancels a focused valid HEX draft without committing', () => {
    const commit = vi.fn()
    render(<ColorInput id="probe" label="probe" value="#ffffff" onChange={commit} />)
    const field = screen.getByLabelText('probe')
    field.focus()
    fireEvent.change(field, { target: { value: '#123456' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(commit.mock.calls).toEqual([])
  })
  it('chart can hide grid and category labels', () => {
    const chart = createChartData()
    Object.assign(chart.style, { showGridLines: false, showCategoryAxis: false })
    const wrap = document.createElement('div')
    wrap.innerHTML = buildNativeChartSvg(chart, 600, 400)
    expect(wrap.querySelectorAll('line').length).toBe(0)
    expect([...wrap.querySelectorAll('text')].filter(t => chart.categories.some(c => c.label === t.textContent))).toHaveLength(0)
  })
  it('chart displays its value axis when enabled', () => {
    const chart = createChartData()
    Object.assign(chart.style, { showValueAxis: true })
    const view = buildNativeChartView(chart)
    const wrap = document.createElement('div')
    wrap.innerHTML = buildNativeChartSvg(chart, 600, 400)
    const text = [...wrap.querySelectorAll('text')].map(el => el.textContent)
    expect(text).toContain(String(view.gridLines![0]!.value))
  })
  it('bar chart has no undeclared line overlay', () => {
    const chart = createChartData()
    const wrap = document.createElement('div')
    wrap.innerHTML = buildNativeChartSvg(chart, 600, 400)
    expect(wrap.querySelectorAll('path[fill="none"]').length).toBe(0)
  })
  it('bar geometry remains inside positive plot limits', () => {
    const chart = createChartData()
    Object.assign(chart.style, { valueMin: 10, valueMax: 20 })
    chart.series[0]!.points.forEach((p, index) => { p.value = [12, 15, 18][index]! })
    const view = buildNativeChartView(chart)
    const bottom = view.plotArea.y + view.plotArea.height
    expect(view.cartesianSeries![0]!.bars!.every(bar => bar.y + bar.height <= bottom)).toBe(true)
  })
})
