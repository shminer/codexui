import { describe, expect, it } from 'vitest'
import { readMath } from '../../markdown/math'
import { codeFormula, imageSource, parseMessageBlocks, resolveChatLink } from './messageMarkdown'

describe('chat Markdown', () => {
  it('separates code, money, escaped markers and inline or display math', () => {
    expect(readMath('$5 and $10', false)).toBeUndefined()
    expect(readMath('$5 + 3$', false)).toEqual({ raw: '$5 + 3$', latex: '5 + 3' })
    expect(readMath('\\(x_1\\)', false)?.latex).toBe('x_1')
    expect(readMath('\\[a+b\\]', true)?.latex).toBe('a+b')
    expect(readMath('$$x_1', true)).toBeUndefined()
    const tokens = parseMessageBlocks('价格 $5 和 $10，\\$20。代码 `$a$` 公式 $x_i$')
    expect(tokens[0]).toMatchObject({ type: 'paragraph', tokens: expect.arrayContaining([
      expect.objectContaining({ type: 'codespan', text: '$a$' }),
      expect.objectContaining({ type: 'inlineMath', latex: 'x_i' }),
    ]) })
    expect(parseMessageBlocks('$$\n\\begin{aligned}a&=1\\\\b&=2\\end{aligned}\n$$')[0]).toMatchObject({ type: 'displayMath' })
    expect(parseMessageBlocks('$$\nx_i')[0]).toMatchObject({ type: 'literal', raw: '$$\nx_i' })
  })

  it('keeps GFM structures and pipes inside code and math table cells', () => {
    const blocks = parseMessageBlocks('> 1. **bold _inside_**\n>    - [x] task\n\n| code | norm |\n| --- | ---: |\n| `a|b` | $|x|$ |')
    expect(blocks[0]).toMatchObject({ type: 'blockquote', tokens: [expect.objectContaining({ type: 'list' })] })
    expect(blocks.at(-1)).toMatchObject({
      type: 'table',
      rows: [[{ tokens: [{ type: 'codespan', text: 'a|b' }] }, { tokens: [{ type: 'inlineMath', latex: '|x|' }] }]],
    })
  })

  it('preserves links containing spaces and resolves relative images against the current project', () => {
    const link = parseMessageBlocks('[docs](./My Files/Doc (1).md)')[0]
    expect(link).toMatchObject({ tokens: [{ type: 'link', href: './My Files/Doc (1).md' }] })
    expect(resolveChatLink('./My Files/Doc (1).md', '/work')).toMatchObject({
      title: './My Files/Doc (1).md',
      href: '/codex-local-open?path=%2Fwork%2FMy%20Files%2FDoc%20(1).md',
    })
    expect(imageSource('../plot.png', '/work/docs')).toBe('/codex-local-image?path=%2Fwork%2Fplot.png')
    expect(resolveChatLink('javascript:alert(1)', '/work')).toBeUndefined()
    expect(imageSource('javascript:alert(1)', '/work')).toBe('')
  })

  it('renders only complete math and latex fences as equations', () => {
    expect(codeFormula(parseMessageBlocks('~~~math\nx^2\n~~~')[0])).toBe(true)
    expect(codeFormula(parseMessageBlocks('~~~latex\nx^2')[0])).toBe(false)
    expect(codeFormula(parseMessageBlocks('~~~js\n$x$\n~~~')[0])).toBe(false)
  })
})
