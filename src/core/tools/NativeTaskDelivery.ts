import { z } from 'zod'
import { componentFrameSchema } from '../../shared/contracts/component-platform'
import { executionSettingsRolesSchema } from '../../shared/workbench/executionSettingsDesktop'
import { taskCapabilitySelectionSchema } from '../../shared/workbench/taskCapabilities'

const handle = z.string().min(1)
const contentText = z.string().min(1)
const sourceVersion = z.enum(['current', 'disk']).optional()
export const nativeTask = z.object({ ...taskCapabilitySelectionSchema.shape, goal: contentText, sources: z.array(handle).optional(), sharedBrief: contentText.optional(),
  sourceVersion, target: z.object({ project: handle.optional(), path: handle, paths: z.array(handle).min(1).optional(), region: componentFrameSchema.optional() }).strict().optional(),
  role: contentText.optional(), model: executionSettingsRolesSchema.shape.conversation.unwrap().optional() })
export const fileDelivery = { delivery: z.literal('files').optional(),
  outputs: z.array(handle).min(1).describe('候选工作空间内必须实际保存的相对文件路径，如widget/index.html；不是成果内容描述。') }
export const textDelivery = { delivery: z.literal('text').describe('需要工具但只交付文字时显式选择；宿主封存完整最终正文和完整程度，无需 outputs 或模型写报告文件。无工具纯分析用 delegate.readonly。') }
const documentDelivery = { delivery: z.literal('document').describe('独立正式页面生产：子任务在已授权目标页直接制作、观察和修正，通过同一文档事务提交；不声明文件outputs，无需父模型再次装配。'),
  target: z.object({ project: handle.optional(), path: handle, paths: z.array(handle).min(1).optional() }).strict().describe('已创建并观察到的正式页面路径；可用 paths 组合独立工作所需的精确页面。宿主继承父执行权限并限制写入到这些页面。') }
export const nativeTaskDelivery = z.union([nativeTask.extend(fileDelivery).strict(), nativeTask.extend(textDelivery).strict(), nativeTask.extend(documentDelivery).strict()])

/** A message targets an existing participant. A job with a fresh delivery resumes that child's own history. */
export const nativeAgentMessage = z.strictObject({ job: handle, text: contentText })
export const isNativeAgentMessage = (input: unknown): input is z.infer<typeof nativeAgentMessage> =>
  nativeAgentMessage.safeParse(input).success
const agentTask = nativeTask.extend({ job: handle.optional() })
export const nativeAgentCall = z.union([nativeAgentMessage, agentTask.extend(fileDelivery).strict(),
  agentTask.extend(textDelivery).strict(), agentTask.extend(documentDelivery).strict()])
