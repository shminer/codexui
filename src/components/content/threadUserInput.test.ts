import { describe, expect, it } from 'vitest'
import { useThreadUserInput } from './threadUserInput'

const options = [{ label: 'A', description: 'First' }, { label: 'B', description: 'Second' }]
const questions = [
  { id: 'color', question: 'Color?', options, isOther: true },
  { id: 'size', question: 'Size?', options },
  { id: 'note', question: 'Note?', options: null },
]

describe('thread user input', () => {
  it('uses the same panel for async titles and plain string options', () => {
    const input = useThreadUserInput({ questions: [{ title: 'Color?', options: ['Blue'] }] })
    expect(input.current.value).toMatchObject({ question: 'Color?', isOther: true, options: [{ label: 'Blue' }] })
    input.choose('Blue')
    expect(input.result()).toEqual({ answers: { 1: { answers: ['Blue'] } } })
  })

  it('advances after a choice, keeps answers on review, and never fills in unvisited questions', () => {
    const input = useThreadUserInput({ questions })
    expect(input.current.value.selected).toBe('')
    input.choose('A')
    expect(input.index.value).toBe(1)
    expect(input.result()).toBeNull()
    input.choose('B')
    input.text.value = '  Notes  '
    input.goTo(0)
    expect(input.current.value.selected).toBe('A')
    input.text.value = 'Blue'
    expect(input.current.value.selected).toBe('')
    expect(input.result()).toEqual({
      answers: { color: { answers: ['Blue'] }, size: { answers: ['B'] }, note: { answers: ['Notes'] } },
    })
    input.choose('B')
    input.goTo(0)
    expect(input.text.value).toBe('')
    expect(input.result()?.answers.color.answers).toEqual(['B'])
  })

  it('returns to the first skipped question and stays on the last choice for confirmation', () => {
    const input = useThreadUserInput({ questions: questions.slice(0, 2) })
    input.goTo(1)
    input.choose('A')
    expect(input.index.value).toBe(0)
    input.text.value = '   '
    input.advance()
    expect(input.index.value).toBe(0)
    input.choose('B')
    input.choose('B')
    expect(input.index.value).toBe(1)
    expect(input.complete.value).toBe(true)
  })

  it('supports a standalone secret without trimming it or sharing drafts between requests', () => {
    const params = { questions: [{ id: 'secret', isSecret: true }] }
    const input = useThreadUserInput({ params })
    input.text.value = ' a b '
    expect(input.result()?.answers.secret.answers).toEqual([' a b '])
    expect(useThreadUserInput({ params }).result()).toBeNull()
  })

  it('keeps progress through remounts and allows skipping only explicitly non-blocking prompts', () => {
    const request = { params: { questions, isBlocking: false } }
    const input = useThreadUserInput(request)
    expect(input.canSkip).toBe(true)
    input.touched.value = true
    input.choose('B')
    const reopened = useThreadUserInput(request)
    expect(reopened.touched.value).toBe(true)
    expect(reopened.index.value).toBe(1)
    reopened.goTo(0)
    expect(reopened.current.value.selected).toBe('B')
    expect(useThreadUserInput({ params: { questions } }).canSkip).toBe(false)
    expect(useThreadUserInput({ params: { questions, isBlocking: true } }).canSkip).toBe(false)
  })
})
