import { computed, reactive, toRefs } from 'vue'
import type { UserInputResult } from '../../types/codex'

type Question = {
  id: string
  header: string
  question: string
  isSecret: boolean
  isOther: boolean
  options: Array<{ label: string; description: string }>
  selected: string
  text: string
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function readQuestions(params: unknown): Question[] {
  const rows = asRecord(params)?.questions
  if (!Array.isArray(rows)) return []
  const questions: Question[] = []
  for (const row of rows) {
    const question = asRecord(row)
    const title = question?.id ? '' : readString(question?.title)
    const id = title ? String(questions.length + 1) : readString(question?.id)
    if (!question || !id) continue
    const options = Array.isArray(question.options) ? question.options : []
    questions.push({
      id,
      header: readString(question.header),
      question: title || readString(question.question),
      isSecret: question.isSecret === true,
      isOther: Boolean(title) || question.isOther === true,
      options: options.map(option => {
        const row = asRecord(option)
        return { label: readString(row?.label ?? option), description: readString(row?.description) }
      }).filter(option => option.label),
      selected: '',
      text: '',
    })
  }
  return questions
}

function answer(question: Question): string {
  return question.selected || (question.isSecret ? question.text : question.text.trim())
}

// Keep progress only while the request is pending, even when its panel unmounts.
const drafts = new WeakMap<object, { questions: Question[]; index: number; touched: boolean }>()

export function useThreadUserInput(request: object) {
  const params = 'params' in request ? request.params : request
  const draft = drafts.get(request) ?? reactive({ questions: readQuestions(params), index: 0, touched: false })
  drafts.set(request, draft)
  const { questions } = draft
  const { index, touched } = toRefs(draft)
  const canSkip = asRecord(params)?.isBlocking === false
  const current = computed(() => questions[index.value])
  const answered = computed(() => Boolean(current.value && answer(current.value)))
  const firstUnanswered = computed(() => questions.findIndex(question => !answer(question)))
  const complete = computed(() => questions.length > 0 && firstUnanswered.value === -1)

  const text = computed({
    get: () => current.value.text,
    set(value: string) {
      current.value.selected = ''
      current.value.text = value
    },
  })

  function goTo(position: number): void {
    if (position >= 0 && position < questions.length) index.value = position
  }

  function advance(): void {
    if (!answered.value) return
    goTo(index.value + 1 < questions.length ? index.value + 1 : firstUnanswered.value)
  }

  function choose(label: string): void {
    current.value.text = ''
    current.value.selected = label
    advance()
  }

  function result(): UserInputResult | null {
    if (!complete.value) return null
    return {
      answers: Object.fromEntries(questions.map(question => [question.id, { answers: [answer(question)] }])),
    }
  }

  return { count: questions.length, index, current, answered, complete, text, goTo, choose, advance, result, canSkip, touched }
}
