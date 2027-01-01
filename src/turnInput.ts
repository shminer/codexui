import { getPathLeafName, normalizePathForComparison } from './pathUtils.js'

export type FileAttachmentParam = { label: string; path: string; fsPath: string }
type Skill = { name: string; path: string }

const SKILLS_HEADER = '# User-selected skills\n'
const SKILL_INSTRUCTIONS = 'Read and apply the selected skills. When delegating or following up with a subagent, include each relevant skill name and SKILL.md path in its task message and ask it to read and apply them. This does not authorize delegation.'

export function hasSubmitContent(text: string, images: readonly unknown[], skills: readonly unknown[], files: readonly unknown[]): boolean {
  return Boolean(text.trim() || images.length || skills.length || files.length)
}

export function readTurnSkills(text: string): Skill[] {
  if (!text.startsWith(SKILLS_HEADER)) return []
  const end = text.indexOf('\n', SKILLS_HEADER.length)
  if (end < 0 || !text.startsWith(SKILL_INSTRUCTIONS, end + 1)) return []
  try {
    const items = JSON.parse(text.slice(SKILLS_HEADER.length, end))
    if (!Array.isArray(items)) return []
    return items.filter(item => typeof item?.name === 'string' && typeof item.path === 'string' && item.name.trim() && item.path.trim())
  } catch {
    return []
  }
}

export function extractLocalImagePathFromUrl(value: string): string {
  if (!value || value.startsWith('data:')) return ''
  try {
    const url = new URL(value, 'http://localhost')
    return url.pathname === '/codex-local-image' ? url.searchParams.get('path')?.trim() ?? '' : ''
  } catch {
    return ''
  }
}

export function buildTurnInput(text: string, imageUrls: string[], skills: Skill[] = [], files: FileAttachmentParam[] = []) {
  const attachments = new Map<string, FileAttachmentParam>()
  for (const { label, path, fsPath } of files) {
    if (!attachments.has(fsPath)) attachments.set(fsPath, { label, path, fsPath })
  }
  const input: Array<Record<string, unknown>> = []
  for (const image of imageUrls) {
    const url = image.trim()
    if (!url) continue
    const path = extractLocalImagePathFromUrl(url)
    if (path && !attachments.has(path)) attachments.set(path, { label: getPathLeafName(path), path, fsPath: path })
    input.push(path ? { type: 'localImage', path } : { type: 'image', url, image_url: url })
  }

  let prefix = ''
  if (skills.length) {
    const selected = new Map<string, Skill>()
    for (const { name, path } of skills) {
      const key = normalizePathForComparison(path)
      if (key && name.trim() && !selected.has(key)) selected.set(key, { name, path })
    }
    if (selected.size) {
      const refs = [...selected.values()]
      for (const skill of refs) input.push({ type: 'skill', ...skill })
      // Steering can reach the model as text alone, without the native skill blocks.
      prefix = `${SKILLS_HEADER}${JSON.stringify(refs)}\n${SKILL_INSTRUCTIONS}\n`
    }
  }
  if (attachments.size) {
    prefix += '# Files mentioned by the user:\n'
    for (const file of attachments.values()) prefix += `\n## ${file.label}: ${file.path}\n`
  }
  input.unshift({ type: 'text', text: prefix ? `${prefix}\n## My request for Codex:\n\n${text}\n` : text })
  return { input, attachments: [...attachments.values()] }
}
