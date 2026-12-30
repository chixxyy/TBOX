import {
  type Env,
  hashPassword,
  verifyPassword,
  signJwt,
  getAuthUser,
  buildSessionResponse,
  isAdminEmail
} from '../../_shared/auth'

export const onRequest = async (ctx: { request: Request; env: Env; params: { action?: string } }) => {
  const { request, env, params } = ctx
  const action = params.action

  if (!env.DB) {
    return Response.json({ error: 'D1 database binding (DB) is missing.' }, { status: 500 })
  }
  if (!env.JWT_SECRET) {
    return Response.json({ error: 'JWT_SECRET is not configured in Cloudflare Pages secrets.' }, { status: 500 })
  }

  // GET /api/auth/session
  if (request.method === 'GET' && action === 'session') {
    const authUser = await getAuthUser(request, env)
    if (!authUser) {
      return Response.json({ session: null })
    }
    const dbUser = await env.DB.prepare('SELECT id, email, full_name, avatar_url FROM users WHERE id = ?')
      .bind(authUser.id)
      .first<any>()
    if (!dbUser) {
      return Response.json({ session: null })
    }
    const authHeader = request.headers.get('Authorization') || ''
    const token = authHeader.slice(7).trim()
    return Response.json({ session: buildSessionResponse(dbUser, token) })
  }

  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405 })
  }

  const body: any = await request.json().catch(() => ({}))

  // POST /api/auth/signup
  if (action === 'signup') {
    const email = String(body.email || '').trim().toLowerCase()
    const password = String(body.password || '')
    const fullName = String(body.full_name || email.split('@')[0] || 'Trader').trim()
    const avatarUrl =
      String(body.avatar_url || '').trim() ||
      `https://ui-avatars.com/api/?name=${encodeURIComponent(fullName)}&background=random`

    if (!email || password.length < 8) {
      return Response.json({ error: 'Password should be at least 8 characters' }, { status: 400 })
    }

    const existing = await env.DB.prepare('SELECT id FROM users WHERE lower(email) = ?').bind(email).first()
    if (existing) {
      return Response.json({ error: 'User already registered' }, { status: 409 })
    }

    const userId = crypto.randomUUID()
    const sessionJti = crypto.randomUUID()
    const passwordHash = await hashPassword(password)
    const nowIso = new Date().toISOString()

    await env.DB.batch([
      env.DB.prepare(
        'INSERT INTO users (id, email, password_hash, full_name, avatar_url, session_jti, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).bind(userId, email, passwordHash, fullName, avatarUrl, sessionJti, nowIso),
      env.DB.prepare('INSERT INTO profiles (id, full_name, avatar_url, bio, updated_at) VALUES (?, ?, ?, ?, ?)').bind(
        userId,
        fullName,
        avatarUrl,
        '',
        nowIso
      ),
      env.DB.prepare('INSERT INTO virtual_accounts (user_id, cash, updated_at) VALUES (?, ?, ?)').bind(
        userId,
        100000,
        nowIso
      )
    ])

    const userObj = { id: userId, email, full_name: fullName, avatar_url: avatarUrl }
    const token = await signJwt(userObj, env.JWT_SECRET, undefined, sessionJti)
    return Response.json({ session: buildSessionResponse(userObj, token) })
  }

  // POST /api/auth/signin
  if (action === 'signin') {
    const email = String(body.email || '').trim().toLowerCase()
    const password = String(body.password || '')

    if (!email || !password) {
      return Response.json({ error: 'Invalid login credentials' }, { status: 400 })
    }

    const row = await env.DB.prepare('SELECT id, email, password_hash, full_name, avatar_url FROM users WHERE lower(email) = ?')
      .bind(email)
      .first<any>()

    if (!row || !(await verifyPassword(password, row.password_hash))) {
      return Response.json({ error: 'Invalid login credentials' }, { status: 401 })
    }

    const sessionJti = crypto.randomUUID()
    await env.DB.prepare('UPDATE users SET session_jti = ? WHERE id = ?').bind(sessionJti, row.id).run().catch(() => {})

    const userObj = { id: row.id, email: row.email, full_name: row.full_name, avatar_url: row.avatar_url }
    const token = await signJwt(userObj, env.JWT_SECRET, undefined, sessionJti)
    return Response.json({ session: buildSessionResponse(userObj, token) })
  }

  // POST /api/auth/password
  if (action === 'password') {
    const authUser = await getAuthUser(request, env)
    if (!authUser) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const newPassword = String(body.password || '')
    if (newPassword.length < 8) {
      return Response.json({ error: 'Password should be at least 8 characters' }, { status: 400 })
    }
    const newHash = await hashPassword(newPassword)
    await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(newHash, authUser.id).run()
    return Response.json({ ok: true })
  }

  // POST /api/auth/admin-wipe (Admin only)
  if (action === 'admin-wipe') {
    const authUser = await getAuthUser(request, env)
    if (!authUser || !isAdminEmail(authUser.email)) {
      return Response.json({ error: 'Forbidden' }, { status: 403 })
    }
    await env.DB.batch([
      env.DB.prepare('DELETE FROM messages'),
      env.DB.prepare('DELETE FROM price_alerts'),
      env.DB.prepare('DELETE FROM portfolio'),
      env.DB.prepare('DELETE FROM virtual_portfolio'),
      env.DB.prepare('DELETE FROM virtual_pending_orders'),
      env.DB.prepare('DELETE FROM sports_predictions'),
      env.DB.prepare('UPDATE virtual_accounts SET cash = 100000'),
      env.DB.prepare(
        "DELETE FROM users WHERE lower(email) NOT IN ('a27976566@gmail.com', 'admin@tradingbox.com')"
      )
    ])
    return Response.json({ ok: true })
  }

  return Response.json({ error: 'Unknown auth action' }, { status: 404 })
}
