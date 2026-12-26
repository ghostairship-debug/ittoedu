import { DismissibleError } from '../ui/DismissibleError'
import { useLayoutEffect, useRef, useState } from 'react'
import { answerProblem, type UserAnswer } from '../../shared/workbench/userQuestion'
import { readableExecutionData, type PendingQuestion } from './executionTimelineModel'

export interface QuestionDraft { chosen: number[]; other: string; scrollTop: number }

export interface ExecutionQuestionCardProps {
  pending: PendingQuestion
  draft?: QuestionDraft
  onDraft?(draft: QuestionDraft): void
  /** Resolves once Main accepted the answer; a rejection keeps the card open with its reason. */
  onAnswer?(answer: UserAnswer): Promise<void>
}

/** A question pauses the run until this explicit answer is accepted. It never takes focus or answers by itself. */
export function ExecutionQuestionCard({ pending, draft, onDraft, onAnswer }: ExecutionQuestionCardProps) {
  const { question } = pending
  const panel = useRef<HTMLElement>(null)
  const [chosen, setChosen] = useState<number[]>([]), [other, setOther] = useState('')
  const [busy, setBusy] = useState(false), [submitted, setSubmitted] = useState(false), [error, setError] = useState('')
  const questionKey = `${pending.runId}:${pending.callId}`
  const currentQuestion = useRef(questionKey)
  currentQuestion.current = questionKey
  useLayoutEffect(() => {
    setChosen(draft?.chosen ?? []); setOther(draft?.other ?? ''); setBusy(false); setSubmitted(false); setError('')
    if (panel.current) panel.current.scrollTop = draft?.scrollTop ?? 0
  }, [questionKey])
  const edit = (choices: number[], text: string) => {
    setChosen(choices); setOther(text)
    onDraft?.({ chosen: choices, other: text, scrollTop: panel.current?.scrollTop ?? 0 })
  }
  const kind = question.responseKind ?? 'choice'
  const send = async (answer: UserAnswer) => {
    const problem = answerProblem(question, answer)
    if (problem) { setError(problem); return }
    if (!onAnswer || busy || submitted) return
    setBusy(true); setError('')
    // Accepted answers stay locked until the run's own event closes this card.
    try { await onAnswer(answer); if (currentQuestion.current === questionKey) setSubmitted(true) }
    catch (failure) { if (currentQuestion.current === questionKey) setError(failure instanceof Error ? failure.message : '回答没有提交，请重试。') }
    finally { if (currentQuestion.current === questionKey) setBusy(false) }
  }
  const locked = busy || submitted || !onAnswer
  const note = other.trim()
  if (question.compareText) return <section className="execution-question execution-question--compare" aria-label="核对文字修改">
    <header><strong>等待回复时，这句话改过了</strong></header>
    <div className="execution-question__comparison">
      <p className="execution-question__text"><strong>原句</strong>{readableExecutionData(question.text.replace(/^原句\n/, ''))}</p>
      {question.options.map((option, index) => <p key={index} className="execution-question__text">
        <strong>{index === 0 ? '现句' : '建议'}</strong>{readableExecutionData(option.description ?? '') || '（空）'}
      </p>)}
    </div>
    <div className="execution-question__confirm">
      {question.options.map((option, index) => <button type="button" key={index} disabled={locked}
        className="execution-question__option" onClick={() => void send({ choices: [index] })}>{option.label}</button>)}
    </div>
    <DismissibleError className="execution-question__error" message={error} onDismiss={() => setError('')} />
  </section>
  return <section ref={panel} className="execution-question" aria-label="AI 的提问"
    onScroll={event => { if (!locked) onDraft?.({ chosen, other, scrollTop: event.currentTarget.scrollTop }) }}>
    <header><strong>{pending.delegation ? '子任务需要你的回答' : question.options.length ? 'AI 需要你的回答' : 'AI 需要你的文字回答'}</strong>
      <small>{question.options.length ? question.multiple ? '可多选，也可独立提交文字' : '点选一项或直接填写文字'
        : '填写后提交，任务会继续'}</small></header>
    <p className="execution-question__text">{readableExecutionData(question.text)}</p>
    {question.options.length > 0 && <div className="execution-question__options" role="group" aria-label="可选答案">
      {question.options.map((option, index) => <button type="button" key={index} disabled={locked}
        className="execution-question__option" aria-pressed={question.multiple ? chosen.includes(index) : undefined}
        onClick={() => question.multiple
          ? edit(chosen.includes(index) ? chosen.filter(item => item !== index) : [...chosen, index].sort((a, b) => a - b), other)
          : void send({ choices: [index] })}>
        <span>{readableExecutionData(option.label)}</span>
        {option.description && <small>{readableExecutionData(option.description)}</small>}
      </button>)}
    </div>}
    {question.multiple && question.options.length > 0 && <button type="button" disabled={locked || chosen.length === 0}
      onClick={() => void send({ choices: chosen })}>提交选择</button>}
    <form className="execution-question__other" onSubmit={event => { event.preventDefault(); void send({ choices: [], other: note }) }}>
      <label>其他想法<textarea value={other} disabled={locked} rows={kind === 'free-text' ? 4 : 2}
        onChange={event => edit(chosen, event.target.value)} placeholder="直接填写你的想法，提交后同一任务继续" /></label>
      <button type="submit" disabled={locked || !note}>提交文字回答</button>
    </form>
    <p className="execution-question__note" role={submitted ? 'status' : undefined}>{submitted ? '已提交回答，任务继续中…' : onAnswer
      ? pending.delegation ? '回答将直接提交给这个子任务，并让它继续处理。'
        : '回答后同一任务继续；输入框里的新消息会排在本任务之后。停止任务则不再回答。' : '当前环境不能提交回答。'}</p>
    <DismissibleError className="execution-question__error" message={error} onDismiss={() => setError('')} />
  </section>
}
