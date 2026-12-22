// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { GlxDeliveryDialog } from '../../../src/renderer/glx/GlxDeliveryDialog'
import { glxDeliveryRequestSchema, type GlxDeliveryRequest } from '../../../src/shared/workbench/glxDelivery'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function setup(protectedByPassword = false) {
  const deliver = vi.fn<(request: GlxDeliveryRequest) => Promise<{ path: string; warnings?: string[] } | null>>()
    .mockResolvedValue(null)
  const onClose = vi.fn()
  render(<GlxDeliveryDialog files={['.guoling/deck.json', '入口.html', '资料/测算.xlsx']} protectedByPassword={protectedByPassword}
    onClose={onClose} deliver={request => deliver(glxDeliveryRequestSchema.parse(request))} />)
  return { onClose, deliver }
}

const choose = (name: string) => fireEvent.click(screen.getByRole('radio', { name }))
const enter = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const submit = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

it('retains choices after cancelling the native picker and reports an enhanced reader fallback', async () => {
  const { deliver, onClose } = setup()
  submit('导出网页')
  await waitFor(() => expect(screen.getByRole('button', { name: '导出网页' })).toBeEnabled())
  expect(onClose).not.toHaveBeenCalled()
  expect(deliver).toHaveBeenCalledWith({ type: 'reader', profile: 'safe' })
  choose('增强档')
  enter('可见水印', '作者')
  enter('隐形水印', '编号A')
  deliver.mockResolvedValueOnce({ path: 'D:\\交付\\阅读.zip', warnings: ['自检失败，已回退安全档'] })
  submit('导出网页')
  expect(await screen.findByText('自检失败，已回退安全档')).toBeVisible()
  expect(screen.getByText('D:\\交付\\阅读.zip')).toBeVisible()
  expect(deliver).toHaveBeenLastCalledWith({ type: 'reader', profile: 'enhanced',
    protection: { preventCopy: true, visibleWatermark: '作者', invisibleWatermark: '编号A' } })
  submit('完成')
  expect(onClose).toHaveBeenCalledOnce()
})

it('keeps an existing password-protected project protected by default and requires matching passphrases', async () => {
  const { deliver } = setup(true)
  choose('可编辑工程')
  expect(screen.getByRole('radio', { name: '口令保护' })).toBeChecked()
  expect(screen.getByText(/口令遗忘后无法找回/)).toBeVisible()
  enter('设置口令', ' x ')
  enter('确认口令', 'x')
  expect(screen.getByRole('alert')).toHaveTextContent('不一致')
  expect(screen.getByRole('button', { name: '另存工程' })).toBeDisabled()
  enter('确认口令', ' x ')
  submit('另存工程')
  await waitFor(() => expect(screen.getByRole('button', { name: '另存工程' })).toBeEnabled())
  expect(deliver).toHaveBeenCalledWith({ type: 'project', passphrase: ' x ' })
  choose('普通工程')
  expect(screen.getByText(/取消口令保护/)).toBeVisible()
  submit('另存工程')
  await waitFor(() => expect(screen.getByRole('button', { name: '另存工程' })).toBeEnabled())
  expect(deliver).toHaveBeenLastCalledWith({ type: 'project', passphrase: null })
})

it('passes only the selected original and keeps a failed delivery open', async () => {
  const { deliver, onClose } = setup()
  choose('单个原件')
  expect(screen.getAllByRole('option')).toHaveLength(2)
  enter('选择原件', '资料/测算.xlsx')
  deliver.mockRejectedValueOnce(new Error('目标文件已存在'))
  submit('导出原件')
  expect(await screen.findByRole('alert')).toHaveTextContent('目标文件已存在')
  expect(deliver).toHaveBeenCalledWith({ type: 'original', sourcePath: '资料/测算.xlsx' })
  expect(glxDeliveryRequestSchema.safeParse({ type: 'original', sourcePath: '入口.html', passphrase: 'x' }).success).toBe(false)
  expect(onClose).not.toHaveBeenCalled()
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(onClose).toHaveBeenCalledOnce()
})

it('saves an independent project without implicit external files and revalidates selected Office sources after changes', async () => {
  const preview = {
    revision: 4,
    groups: [
      { id: 'inside', source: '旧预算.xlsx', kind: 'embedded', consumers: [{ document: '报告.docx', count: 1, locations: ['首段'] }] },
      { id: 'extra', source: '外部.xlsx', kind: 'include', consumers: [{ document: '周报.pptx', count: 2, locations: ['第二页'] }] },
    ],
    skipped: [{ document: '周报.pptx', count: 1, source: '备注.docx', reason: '引用值不同' }],
  }
  const previewOfficeCopy = vi.fn().mockResolvedValueOnce(preview).mockResolvedValue({ ...preview, revision: 5 })
  const saveIndependentCopy = vi.fn().mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ path: 'D:/新工程.glx', detached: 0, converted: 2, remaining: 1 })
  vi.stubGlobal('desktopAPI', { documents: { previewOfficeCopy, saveIndependentCopy } })
  const deliver = vi.fn()
  const dialog = (revision: number) => <GlxDeliveryDialog files={['报告.docx', '周报.pptx']} protectedByPassword
    documentId="active" epoch="one" revision={revision} workspaceDirectory="D:/资料" onClose={vi.fn()} deliver={deliver} />
  const view = render(dialog(4))
  const types = within(screen.getByRole('radiogroup', { name: '交付内容' }))
  expect(types.getAllByRole('radio')).toHaveLength(3)
  expect(screen.queryByRole('radio', { name: '独立副本' })).not.toBeInTheDocument()
  choose('可编辑工程')
  expect(screen.getByRole('radio', { name: '另存并继续编辑' })).toBeChecked()
  enter('设置口令', 'temporary')
  choose('独立副本')
  expect(types.getByRole('radio', { name: '可编辑工程' })).toBeChecked()
  expect(screen.queryByLabelText('设置口令')).not.toBeInTheDocument()
  expect(await screen.findByText(/引用值不同/)).toBeVisible()
  expect(previewOfficeCopy).toHaveBeenCalledWith('active', 'one', 'D:/资料')
  expect(screen.getByText(/仍需原口令/)).toBeVisible()
  expect(screen.getByRole('checkbox', { name: /复用已有原件/ })).not.toBeChecked()
  const include = () => screen.getByRole('checkbox', { name: /收录完整原件.*外部.xlsx/ })
  expect(include()).not.toBeChecked()
  submit('另存独立副本')
  await waitFor(() => expect(screen.getByRole('button', { name: '另存独立副本' })).toBeEnabled())
  expect(saveIndependentCopy).toHaveBeenCalledWith('active', 'one')
  fireEvent.click(include())
  view.rerender(dialog(5))
  expect(screen.getByRole('button', { name: '另存独立副本' })).toBeDisabled()
  submit('重新核对')
  await waitFor(() => expect(include()).not.toBeChecked())
  fireEvent.click(include())
  submit('另存独立副本')
  expect(await screen.findByText('D:/新工程.glx')).toBeVisible()
  expect(screen.getByRole('status')).toHaveTextContent('已转换 2 处引用，仍有 1 处外部引用')
  expect(saveIndependentCopy).toHaveBeenLastCalledWith('active', 'one', { revision: 5, directory: 'D:/资料', selected: ['extra'] })
  expect(deliver).not.toHaveBeenCalled()
})
