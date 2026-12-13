import { BookOpen, CalendarClock, Clapperboard, GitFork, PanelsTopLeft } from 'lucide-react'

export const sections = [
  ['board', '工作流画布', GitFork],
  ['design', '设计画布', PanelsTopLeft],
  ['storyboard', '分镜剪辑', Clapperboard],
  ['schedule', '定时任务', CalendarClock],
  ['library', '项目资料', BookOpen],
] as const

export type StudioSection = typeof sections[number][0]
