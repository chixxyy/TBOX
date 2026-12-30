export interface D1Result<T = any> {
  results: T[]
  success: boolean
  meta: { changes?: number; duration?: number }
}

export interface D1PreparedStatement {
  bind(...values: any[]): D1PreparedStatement
  first<T = any>(colName?: string): Promise<T | null>
  all<T = any>(): Promise<D1Result<T>>
  run(): Promise<D1Result>
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement
  batch<T = any>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>
}

export interface Env {
  DB: D1Database
  JWT_SECRET?: string
  ODDS_API_KEY?: string
  VITE_ODDS_API_KEY?: string
  GEMINI_API_KEY?: string
  VITE_GEMINI_API_KEY?: string
  FINNHUB_TOKEN?: string
  VITE_FINNHUB_TOKEN?: string
}

export interface AuthUser {
  id: string
  email: string
  full_name: string
  avatar_url: string
  jti?: string
}

export const ADMIN_EMAILS = new Set(['a27976566@gmail.com', 'admin@tradingbox.com'])

export function isAdminEmail(email?: string | null): boolean {
  return !!email && ADMIN_EMAILS.has(email.toLowerCase())
}

const enc = new TextEncoder()
const dec = new TextDecoder()

function toBase64Url(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!)
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4)
  const bin = atob(padded)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i)
  }
  return bytes
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
    keyMaterial,
    256
  )
  return `pbkdf2_100k$${toBase64Url(salt)}$${toBase64Url(new Uint8Array(bits))}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$')
  if (parts.length !== 3) return false
  const iterations = parts[0] === 'pbkdf2_100k' ? 100000 : parts[0] === 'pbkdf2' ? 10000 : 0
  if (!iterations) return false
  const salt = fromBase64Url(parts[1]!)
  const expected = parts[2]!
  const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    256
  )
  const actual = toBase64Url(new Uint8Array(bits))
  if (actual.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < actual.length; i++) {
    diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i)
  }
  return diff === 0
}

async function getHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

export async function signJwt(
  user: AuthUser,
  secret: string,
  ttlSeconds = 60 * 60 * 24 * 30,
  jti?: string
): Promise<string> {
  const header = toBase64Url(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })))
  const now = Math.floor(Date.now() / 1000)
  const payload = toBase64Url(
    enc.encode(
      JSON.stringify({
        sub: user.id,
        email: user.email,
        full_name: user.full_name,
        avatar_url: user.avatar_url,
        ...(jti ? { jti } : {}),
        iat: now,
        exp: now + ttlSeconds
      })
    )
  )
  const data = `${header}.${payload}`
  const key = await getHmacKey(secret)
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data)))
  return `${data}.${toBase64Url(sig)}`
}

export async function verifyJwt(token: string, secret: string): Promise<AuthUser | null> {
  try {
    const parts = token.split('.')
    if (parts.length !== 3) return null
    const [header, payload, sigStr] = parts
    const key = await getHmacKey(secret)
    const valid = await crypto.subtle.verify('HMAC', key, fromBase64Url(sigStr!), enc.encode(`${header}.${payload}`))
    if (!valid) return null
    const claims = JSON.parse(dec.decode(fromBase64Url(payload!)))
    if (!claims.sub || !claims.exp || claims.exp < Math.floor(Date.now() / 1000)) return null
    return {
      id: String(claims.sub),
      email: String(claims.email || ''),
      full_name: String(claims.full_name || ''),
      avatar_url: String(claims.avatar_url || ''),
      jti: claims.jti ? String(claims.jti) : undefined
    }
  } catch {
    return null
  }
}

export async function getAuthUser(request: Request, env: Env): Promise<AuthUser | null> {
  if (!env.JWT_SECRET) return null
  const authHeader = request.headers.get('Authorization') || ''
  if (!authHeader.startsWith('Bearer ')) return null
  const token = authHeader.slice(7).trim()
  if (!token) return null
  const claims = await verifyJwt(token, env.JWT_SECRET)
  if (!claims) return null
  if (claims.jti && env.DB) {
    try {
      const row = await env.DB.prepare('SELECT session_jti FROM users WHERE id = ?')
        .bind(claims.id)
        .first<{ session_jti?: string | null }>()
      if (!row || (row.session_jti && row.session_jti !== claims.jti)) {
        return null
      }
    } catch { /* ignore if column not yet migrated */ }
  }
  return claims
}

export function buildSessionResponse(user: AuthUser, token: string) {
  return {
    access_token: token,
    token_type: 'bearer',
    expires_in: 60 * 60 * 24 * 30,
    user: {
      id: user.id,
      email: user.email,
      role: 'authenticated',
      user_metadata: {
        full_name: user.full_name,
        nickname: user.full_name,
        avatar_url: user.avatar_url
      }
    }
  }
}
