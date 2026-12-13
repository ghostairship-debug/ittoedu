import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { createChartData, type ChartData } from '../../src/components/chart/data'
import { ChartProperties } from '../../src/renderer/ui/properties/ChartProperties'
import { createChartPropertiesCommands } from '../../src/renderer/ui/properties/chartPropertiesCommands'

afterEach(cleanup)

it('discards a valid chart value when clicking Reset but still applies it on ordinary focus loss', async () => {
  const user = userEvent.setup()
  const chart = createChartData()
  const commit = vi.fn((_next: ChartData) => null)
  render(<ChartProperties node={{ id: 'chart', type: 'chart', ...chart }} bindingKey="chart"
    commands={createChartPropertiesCommands(chart, commit, vi.fn())} />)

  const input = screen.getByLabelText('系列一 在 甲 的值')
  const reset = screen.getByRole('button', { name: '重置' })
  await user.clear(input)
  await user.type(input, '42')
  await user.click(reset)
  expect(commit).not.toHaveBeenCalled()
  expect(input).toHaveValue('20')
  expect(reset).toBeDisabled()

  await user.clear(input)
  await user.type(input, '37')
  await user.tab()
  expect(commit).toHaveBeenCalledTimes(1)
  expect(commit.mock.calls[0]![0].series[0]!.points[0]!.value).toBe(37)
})
