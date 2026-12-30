import { getSchema } from '@tiptap/core'
import { Transform } from '@tiptap/pm/transform'
import { describe, expect, it } from 'vitest'
import { openDocument, resourceUrl, richExtensions } from './richDocument'

const cwd = '/project/notes'

function parse(source: string) {
  const extensions = richExtensions(cwd)
  const schema = getSchema(extensions)
  const { doc, serializer } = openDocument(source, extensions)
  const original = schema.nodeFromJSON(doc)
  original.check()
  return { original, serialize: serializer(original), schema }
}

describe('Markdown visual editor', () => {
  it('preserves untouched markup, source comments, math and diagram fences', () => {
    const tail = '\n\n<!-- keep -->\n\n\\[x^2\\]\n\n~~~mermaid\nflowchart LR\nA --> B\n~~~\n'
    const { original, schema, serialize } = parse('# Before' + tail)
    expect(serialize(original)).toBe('# Before' + tail)
    expect(original.child(1).type.name).toBe('rawSource')
    expect(original.child(2).type.name).toBe('blockMath')
    expect(original.child(3).type.name).toBe('mermaid')
    const changed = new Transform(original).replaceWith(1, 7, schema.text('After')).doc
    expect(serialize(changed)).toBe('# After' + tail)
  })

  it('keeps local resources relative and inline TeX intact when editing adjacent text', () => {
    const { original, schema, serialize } = parse('Old $x_i$ [guide](../guide.md) ![logo](img/logo.png)')
    const changed = new Transform(original).replaceWith(1, 4, schema.text('New')).doc
    expect(serialize(changed)).toContain('New $x_i$ [guide](../guide.md) ![logo](img/logo.png)')
  })

  it('renders GFM tasks, tables and formula fences as editable nodes', () => {
    const { original } = parse('- [x] one\n- [ ] two\n\n| A | B |\n|---|---|\n| c | d |\n\n```math\nx^2\n```')
    expect(original.child(0).type.name).toBe('taskList')
    expect(original.child(1).type.name).toBe('table')
    expect(original.child(2).type.name).toBe('blockMath')
  })

  it('keeps pipes inside table code spans and equations', () => {
    const { original } = parse('| Code | Norm |\n| --- | --- |\n| \x60a|b\x60 | $|x|$ |')
    const row = original.child(0).child(1)
    expect(row.childCount).toBe(2)
    expect(row.child(0).textContent).toBe('a|b')
    expect(row.child(1).child(0).child(0).attrs.value).toBe('|x|')
  })

  it('preserves HTML as source instead of opening it in the document', () => {
    const { original } = parse('<script>alert("hello")</script>\n\ntext <img src="x">')
    expect(original.child(0).type.name).toBe('rawSource')
    expect(original.child(1).type.name).toBe('rawSource')
  })

  it('resolves local files against the document and rejects active URL schemes', () => {
    const { original } = parse('![pic](../img/my photo (1).png)')
    expect(original.child(0).child(0).attrs.src).toBe('../img/my photo (1).png')
    expect(resourceUrl('../guide.md', cwd)).toBe('/codex-local-open?path=%2Fproject%2Fguide.md')
    expect(resourceUrl('./img/a%20b.png', cwd, true)).toBe('/codex-local-image?path=%2Fproject%2Fnotes%2Fimg%2Fa%20b.png')
    expect(resourceUrl('javascript:alert(1)', cwd)).toBeNull()
    expect(resourceUrl('data:text/html;base64,abc', cwd, true)).toBeNull()
  })
})
