import { mediaOrigin, MediaDeliveryError } from './media-cdn'

function invalid(): never {
  throw new MediaDeliveryError(409, 'HLS_MEDIA_REFERENCE_INVALID')
}

// Never fetch a URI supplied by a playlist. Only convert an unambiguous,
// configured bucket path (or our media host) back to the authorized tree.
export function playlistKey(root: string, manifest: string, raw: string) {
  if (!raw || /[\\\u0000-\u001f\u007f#]/.test(raw) || raw.includes('{$') ||
      /%(?:2e|2f|5c|25|00|3f|23)/i.test(raw.split('?')[0])) invalid()
  let path = raw.split('?')[0]
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(raw)) {
    let url: URL
    try { url = new URL(raw.startsWith('//') ? 'https:' + raw : raw) } catch { invalid() }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) invalid()
    path = url.pathname
    if (url.protocol + '//' + url.host !== mediaOrigin) {
      const bucket = process.env.S3_BUCKET
      const endpoint = new URL(process.env.S3_ENDPOINT!)
      if (!bucket || endpoint.username || endpoint.password) invalid()
      const prefix = endpoint.pathname.replace(/\/$/, '') + '/'
      if (!path.startsWith(prefix)) invalid()
      const virtual = bucket.toLowerCase() + '.' + endpoint.host
      const knownHost = endpoint.hostname.startsWith(bucket.toLowerCase() + '.')
      if (url.host === virtual || (knownHost && url.host === endpoint.host)) {
        path = '/' + path.slice(prefix.length)
      } else if (url.host === endpoint.host && path.startsWith(prefix + bucket + '/')) {
        path = path.slice(prefix.length + bucket.length)
      } else invalid()
    }
  }
  // Strip former transport credentials. A pinned version, byte transform
  // or unknown selector may represent other bytes and must not be lost.
  const query = new URLSearchParams(raw.includes('?') ? raw.slice(raw.indexOf('?') + 1) : '')
  for (const k of query.keys()) {
    if (!/^(auth_key|x-amz-(algorithm|credential|date|expires|security-token|signature|signedheaders|content-sha256)|q-(sign-algorithm|ak|sign-time|key-time|header-list|url-param-list|signature))$/i.test(k)) invalid()
  }
  try { path = decodeURIComponent(path) } catch { invalid() }
  if (!path || /[\\\u0000-\u001f\u007f?#]/.test(path) || path.includes('{$')) invalid()
  const folder = root.slice(0, root.lastIndexOf('/') + 1)
  const relative = !path.startsWith('/')
  const parts = relative ? manifest.split('/').slice(0, -1) : []
  for (const part of (relative ? path : path.slice(1)).split('/')) {
    if (part === '.') continue
    if (!part) invalid()
    if (part === '..') {
      if (!parts.length) invalid()
      parts.pop()
    } else parts.push(part)
  }
  const key = parts.join('/')
  if (!key || (folder ? !key.startsWith(folder) : key.includes('/'))) invalid()
  return key
}

export function assertPlaylistLine(line: string) {
  // Do not let unsupported substitution, content steering or unquoted
  // attributes manufacture a URL after the allowlist has been applied.
  if (line.includes('{$') || /^#EXT-X-(?:DEFINE|CONTENT-STEERING):/i.test(line)) invalid()
  if (line.startsWith('#EXT') && /(?:[:,]|\s)(?:[\w-]+-)?URI\s*=/i.test(line.replace(/URI=(["'])(.*?)\1/gi, ''))) invalid()
}
