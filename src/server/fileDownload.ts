import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { basename } from 'node:path'
import { pipeline } from 'node:stream/promises'
import contentDisposition from 'content-disposition'

// Open the authorized target only. Keep the original filename for symlink downloads.
export async function sendFileDownload(res: ServerResponse, localPath: string, requestedPath: string): Promise<void> {
  res.setHeader('Cache-Control', 'private, no-store')
  // Avoid blocking a worker on a named pipe before checking the file type.
  const handle = await open(localPath, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => null)
  try {
    const info = await handle?.stat()
    if (!handle || !info?.isFile()) {
      res.statusCode = handle ? 400 : 404
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: handle ? 'Expected a regular file.' : 'File not found.' }))
      return
    }
    res.setHeader('Content-Disposition', contentDisposition(basename(requestedPath)))
    res.setHeader('Content-Type', 'application/octet-stream')
    res.setHeader('Content-Length', info.size)
    if (res.req.method === 'HEAD' || info.size === 0) {
      res.end()
      return
    }
    await pipeline(handle.createReadStream({ autoClose: false, end: info.size - 1 }), res)
  } catch {
    if (!res.destroyed) res.destroy()
  } finally {
    await handle?.close()
  }
}
