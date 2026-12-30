import { parseFileReference, resolveRelativePath, trimLinkWrappers } from '../fileReferences'
import { isAbsoluteLikePath, normalizeFileUrlToPath } from '../pathUtils'

function decodePath(path: string): string {
  // A literal percent in a filename needn't prevent decoding adjacent URL escapes.
  try { return decodeURIComponent(path.replace(/%(?![a-f\d]{2})/giu, '%25')) } catch { return path }
}

export function resolveResource(target: string, cwd: string, image: boolean, explicit: boolean) {
  const value = target.trim()
  if (!value || /[\u0000-\u001f]/u.test(value)) return
  if (/^https?:\/\//iu.test(value) ||
    (!image && /^(?:mailto:|#)/iu.test(value)) ||
    (image && /^(?:data:image\/|blob:|\/codex-local-image\?)/iu.test(value))) {
    return { href: value, title: value, label: value }
  }
  const core = trimLinkWrappers(value).core
  const position = core.match(/(?:#L(\d+)(?:C\d+)?|:(\d+)(?::\d+)?)$/u)
  const raw = position ? core.slice(0, position.index) : core
  if (/^[a-z][a-z\d+.-]*:/iu.test(raw) && !/^(?:file:|[a-z]:[\\/])/iu.test(raw)) return
  // In code spans the percent escapes are part of the filename, not a URL.
  if (!explicit && !parseFileReference(raw.replace(/%[\da-f]{2}/giu, '_'))) return
  const title = explicit && !/^file:/iu.test(raw) ? decodePath(raw) : normalizeFileUrlToPath(raw)
  if (!title || /[\u0000-\u001f]/u.test(title)) return
  const absolute = resolveRelativePath(title, cwd)
  if (!isAbsoluteLikePath(absolute)) return
  const href = '/codex-local-' + (image ? 'image' : 'open') + '?path=' + encodeURIComponent(absolute)
  return { href, title, label: position ? title + ':' + (position[1] || position[2]) : title }
}

export function resourceUrl(target: string, cwd: string, image = false): string | null {
  return resolveResource(target, cwd, image, true)?.href ?? null
}
