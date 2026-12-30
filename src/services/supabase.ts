// ============================================================================
// CLOUDFLARE D1 ADAPTER (with DEV-only localStorage fallback for `vite dev`)
// ============================================================================

const TOKEN_KEY = 'tbox_d1_token'
const STORAGE_PREFIX = 'tbox_local_db_'
const LOCAL_SESSION_KEY = 'tbox_local_auth_session'
const LOCAL_USERS_KEY = 'tbox_local_auth_users'

const DEV_ADMIN_PASSWORD = import.meta.env.DEV ? 'admin1234' : crypto.randomUUID()

let useLocalDevFallback = false
let cachedSession: any = null

function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

function setStoredToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
  } catch { /* ignore */ }
}

const authListeners = new Set<(event: string, session: any) => void>()

function emitAuth(event: string, session: any) {
  cachedSession = session
  authListeners.forEach(cb => {
    try { cb(event, session) } catch { /* ignore */ }
  })
}

// ============================================================================
// DEV-ONLY LOCAL FALLBACK (Used only when running `npm run dev` without Pages)
// ============================================================================

interface LocalUser {
  id: string
  email: string
  password: string
  user_metadata: { full_name: string; nickname?: string; avatar_url: string }
}

function getLocalUsers(): LocalUser[] {
  if (!import.meta.env.DEV) return []
  try {
    const raw = localStorage.getItem(LOCAL_USERS_KEY)
    if (raw) return JSON.parse(raw)
  } catch { /* ignore */ }
  const initial: LocalUser[] = [
    {
      id: '00000000-0000-4000-a000-000000000001',
      email: 'a27976566@gmail.com',
      password: DEV_ADMIN_PASSWORD,
      user_metadata: {
        full_name: 'Admin',
        nickname: 'Admin',
        avatar_url: 'https://ui-avatars.com/api/?name=Admin&background=3b82f6&color=fff&rounded=true'
      }
    }
  ]
  localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(initial))
  return initial
}

class LocalDevQueryBuilder {
  private table: string
  private op: 'select' | 'insert' | 'update' | 'delete' = 'select'
  private payload: any = null
  private filters: Array<(row: any) => boolean> = []
  private orderField: string | null = null
  private orderAsc = true
  private limitCount: number | null = null
  private isSingle = false
  private isMaybeSingle = false

  constructor(table: string) {
    this.table = table
  }
  select(_cols = '*', _opts?: any) { return this }
  insert(data: any) { this.op = 'insert'; this.payload = data; return this }
  update(data: any) { this.op = 'update'; this.payload = data; return this }
  delete(_opts?: any) { this.op = 'delete'; return this }
  eq(col: string, val: any) { this.filters.push(r => String(r[col]) === String(val)); return this }
  order(col: string, opts?: { ascending?: boolean }) { this.orderField = col; this.orderAsc = opts?.ascending ?? true; return this }
  limit(n: number) { this.limitCount = n; return this }
  single() { this.isSingle = true; return this }
  maybeSingle() { this.isMaybeSingle = true; return this }

  private exec() {
    let rows: any[] = []
    try { rows = JSON.parse(localStorage.getItem(STORAGE_PREFIX + this.table) || '[]') } catch { rows = [] }

    if (this.op === 'select') {
      let matched = rows.filter(r => this.filters.every(fn => fn(r)))
      if (this.orderField) {
        const f = this.orderField, asc = this.orderAsc
        matched.sort((a, b) => (a[f] < b[f] ? (asc ? -1 : 1) : a[f] > b[f] ? (asc ? 1 : -1) : 0))
      }
      if (this.limitCount !== null) matched = matched.slice(0, this.limitCount)
      if (this.isSingle) return matched.length ? { data: matched[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'No rows' } }
      if (this.isMaybeSingle) return { data: matched[0] || null, error: null }
      return { data: matched, error: null, count: matched.length }
    }
    if (this.op === 'insert') {
      const items = Array.isArray(this.payload) ? this.payload : [this.payload]
      const nowIso = new Date().toISOString()
      const inserted = items.map(it => ({ id: it.id || crypto.randomUUID(), created_at: it.created_at || nowIso, ...it }))
      rows.push(...inserted)
      localStorage.setItem(STORAGE_PREFIX + this.table, JSON.stringify(rows))
      return { data: this.isSingle || this.isMaybeSingle ? inserted[0] : inserted, error: null, count: inserted.length }
    }
    if (this.op === 'update') {
      let count = 0
      rows = rows.map(r => (this.filters.every(fn => fn(r)) ? (count++, { ...r, ...this.payload }) : r))
      localStorage.setItem(STORAGE_PREFIX + this.table, JSON.stringify(rows))
      return { data: null, error: null, count }
    }
    if (this.op === 'delete') {
      const remaining = rows.filter(r => !this.filters.every(fn => fn(r)))
      const count = rows.length - remaining.length
      localStorage.setItem(STORAGE_PREFIX + this.table, JSON.stringify(remaining))
      return { data: null, error: null, count }
    }
    return { data: null, error: null }
  }

  then(onfulfilled?: any, onrejected?: any) {
    return Promise.resolve(this.exec()).then(onfulfilled, onrejected)
  }
}

// ============================================================================
// CLOUDFLARE D1 QUERY BUILDER (/api/db/[table])
// ============================================================================

class D1QueryBuilder {
  private table: string
  private op: 'select' | 'insert' | 'update' | 'delete' = 'select'
  private payload: any = null
  private eqFilters: Array<[string, string]> = []
  private orderSpec: string | null = null
  private limitCount: number | null = null
  private isSingle = false
  private isMaybeSingle = false

  constructor(table: string) {
    this.table = table
  }

  select(_cols = '*', _opts?: any) { return this }
  insert(data: any) { this.op = 'insert'; this.payload = data; return this }
  update(data: any) { this.op = 'update'; this.payload = data; return this }
  delete(_opts?: any) { this.op = 'delete'; return this }
  eq(col: string, val: any) { this.eqFilters.push([col, String(val)]); return this }
  order(col: string, opts?: { ascending?: boolean }) {
    this.orderSpec = `${col}.${opts?.ascending === false ? 'desc' : 'asc'}`
    return this
  }
  limit(n: number) { this.limitCount = n; return this }
  single() { this.isSingle = true; return this }
  maybeSingle() { this.isMaybeSingle = true; return this }

  private async exec(): Promise<{ data: any; error: any; count?: number }> {
    if (useLocalDevFallback) {
      const local = new LocalDevQueryBuilder(this.table)
      if (this.op === 'insert') local.insert(this.payload)
      else if (this.op === 'update') local.update(this.payload)
      else if (this.op === 'delete') local.delete()
      this.eqFilters.forEach(([c, v]) => local.eq(c, v))
      if (this.orderSpec) {
        const [col, dir] = this.orderSpec.split('.')
        local.order(col!, { ascending: dir !== 'desc' })
      }
      if (this.limitCount !== null) local.limit(this.limitCount)
      if (this.isSingle) local.single()
      if (this.isMaybeSingle) local.maybeSingle()
      return local.then((r: any) => r)
    }

    const params = new URLSearchParams()
    for (const [c, v] of this.eqFilters) params.append(`eq.${c}`, v)
    if (this.orderSpec) params.set('order', this.orderSpec)
    if (this.limitCount !== null) params.set('limit', String(this.limitCount))

    const qs = params.toString()
    const url = `/api/db/${this.table}${qs ? `?${qs}` : ''}`
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    const token = getStoredToken()
    if (token) headers['Authorization'] = `Bearer ${token}`

    const method =
      this.op === 'select' ? 'GET' :
      this.op === 'insert' ? 'POST' :
      this.op === 'update' ? 'PATCH' : 'DELETE'

    try {
      const res = await fetch(url, {
        method,
        headers,
        body: this.op === 'insert' || this.op === 'update' ? JSON.stringify(this.payload) : undefined
      })

      if (import.meta.env.DEV && res.status === 404) {
        useLocalDevFallback = true
        return this.exec()
      }

      const json: any = await res.json().catch(() => ({}))
      if (!res.ok || json.error) {
        return { data: null, error: json.error || { message: `HTTP ${res.status}` } }
      }

      if (this.op === 'select') {
        const rows = Array.isArray(json.data) ? json.data : []
        if (this.isSingle) {
          if (rows.length === 0) return { data: null, error: { code: 'PGRST116', message: 'No rows found' } }
          return { data: rows[0], error: null }
        }
        if (this.isMaybeSingle) {
          return { data: rows[0] || null, error: null }
        }
        return { data: rows, error: null, count: json.count ?? rows.length }
      }

      return { data: json.data ?? null, error: null, count: json.count }
    } catch (err: any) {
      return { data: null, error: { message: err?.message || 'Network error' } }
    }
  }

  then<TResult1 = any, TResult2 = never>(
    onfulfilled?: ((value: { data: any; error: any; count?: number }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.exec().then(onfulfilled, onrejected)
  }
}

// ============================================================================
// AUTH CLIENT (/api/auth/*)
// ============================================================================

const d1Auth = {
  async getSession(): Promise<{ data: { session: any }; error: any }> {
    if (useLocalDevFallback && import.meta.env.DEV) {
      const raw = localStorage.getItem(LOCAL_SESSION_KEY)
      const sess = raw ? JSON.parse(raw) : null
      cachedSession = sess
      return { data: { session: sess }, error: null }
    }

    const token = getStoredToken()
    if (!token) {
      return { data: { session: null }, error: null }
    }

    try {
      const res = await fetch('/api/auth/session', {
        headers: { Authorization: `Bearer ${token}` }
      })
      if (import.meta.env.DEV && res.status === 404) {
        useLocalDevFallback = true
        return this.getSession()
      }
      const json: any = await res.json().catch(() => ({}))
      if (!res.ok || !json.session) {
        setStoredToken(null)
        cachedSession = null
        return { data: { session: null }, error: null }
      }
      cachedSession = json.session
      return { data: { session: json.session }, error: null }
    } catch {
      return { data: { session: cachedSession }, error: null }
    }
  },

  async getUser() {
    if (cachedSession?.user) return { data: { user: cachedSession.user }, error: null }
    const { data } = await this.getSession()
    return { data: { user: data.session?.user || null }, error: null }
  },

  async signInWithPassword({ email, password }: { email: string; password: string }) {
    if (!useLocalDevFallback) {
      try {
        const res = await fetch('/api/auth/signin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password })
        })
        if (import.meta.env.DEV && res.status === 404) {
          useLocalDevFallback = true
        } else {
          const json: any = await res.json().catch(() => ({}))
          if (!res.ok || !json.session) {
            return { data: { user: null, session: null }, error: new Error(json.error || 'Invalid login credentials') }
          }
          setStoredToken(json.session.access_token)
          emitAuth('SIGNED_IN', json.session)
          return { data: { user: json.session.user, session: json.session }, error: null }
        }
      } catch (err: any) {
        return { data: { user: null, session: null }, error: new Error(err?.message || 'Failed to fetch') }
      }
    }

    // DEV-only local fallback
    const users = getLocalUsers()
    const user = users.find(u => u.email.toLowerCase() === email.trim().toLowerCase() && u.password === password)
    if (!user) return { data: { user: null, session: null }, error: new Error('Invalid login credentials') }
    const session = { access_token: 'dev-' + user.id, token_type: 'bearer', expires_in: 360000, user: { id: user.id, email: user.email, role: 'authenticated', user_metadata: user.user_metadata } }
    localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(session))
    emitAuth('SIGNED_IN', session)
    return { data: { user: session.user, session }, error: null }
  },

  async signUp({ email, password, options }: { email: string; password: string; options?: any }) {
    if (!useLocalDevFallback) {
      try {
        const res = await fetch('/api/auth/signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email,
            password,
            full_name: options?.data?.full_name,
            avatar_url: options?.data?.avatar_url
          })
        })
        if (import.meta.env.DEV && res.status === 404) {
          useLocalDevFallback = true
        } else {
          const json: any = await res.json().catch(() => ({}))
          if (!res.ok || !json.session) {
            return { data: { user: null, session: null }, error: new Error(json.error || 'Signup failed') }
          }
          setStoredToken(json.session.access_token)
          emitAuth('SIGNED_IN', json.session)
          return { data: { user: json.session.user, session: json.session }, error: null }
        }
      } catch (err: any) {
        return { data: { user: null, session: null }, error: new Error(err?.message || 'Failed to fetch') }
      }
    }

    const users = getLocalUsers()
    const cleanEmail = email.trim().toLowerCase()
    if (users.some(u => u.email.toLowerCase() === cleanEmail)) {
      return { data: { user: null, session: null }, error: new Error('User already registered') }
    }
    const newUser: LocalUser = {
      id: crypto.randomUUID(),
      email: email.trim(),
      password,
      user_metadata: {
        full_name: options?.data?.full_name || cleanEmail.split('@')[0] || 'User',
        nickname: options?.data?.full_name || cleanEmail.split('@')[0] || 'User',
        avatar_url: options?.data?.avatar_url || `https://ui-avatars.com/api/?name=U&background=random`
      }
    }
    users.push(newUser)
    localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(users))
    const session = { access_token: 'dev-' + newUser.id, token_type: 'bearer', expires_in: 360000, user: { id: newUser.id, email: newUser.email, role: 'authenticated', user_metadata: newUser.user_metadata } }
    localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(session))
    emitAuth('SIGNED_IN', session)
    return { data: { user: session.user, session }, error: null }
  },

  async updateUser({ password }: { password?: string }) {
    if (!password) return { data: { user: cachedSession?.user || null }, error: null }
    if (useLocalDevFallback && import.meta.env.DEV) {
      const users = getLocalUsers()
      const idx = users.findIndex(u => u.id === cachedSession?.user?.id)
      if (idx !== -1 && users[idx]) {
        users[idx].password = password
        localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(users))
      }
      return { data: { user: cachedSession?.user || null }, error: null }
    }
    const token = getStoredToken()
    const res = await fetch('/api/auth/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token || ''}` },
      body: JSON.stringify({ password })
    })
    const json: any = await res.json().catch(() => ({}))
    if (!res.ok) return { data: { user: null }, error: new Error(json.error || 'Update failed') }
    return { data: { user: cachedSession?.user || null }, error: null }
  },

  async resetPasswordForEmail(_email: string, _options?: any) {
    return { data: null, error: new Error('目前使用 Cloudflare D1 認證，請聯絡管理員協助重設密碼。') }
  },

  async signOut() {
    setStoredToken(null)
    if (import.meta.env.DEV) localStorage.removeItem(LOCAL_SESSION_KEY)
    emitAuth('SIGNED_OUT', null)
    return { error: null }
  },

  onAuthStateChange(callback: (event: string, session: any) => void) {
    authListeners.add(callback)
    return {
      data: {
        subscription: {
          unsubscribe: () => {
            authListeners.delete(callback)
          }
        }
      }
    }
  }
}

// ============================================================================
// REALTIME POLLING CHANNEL FOR MESSAGES
// ============================================================================

function createChannel(name: string) {
  const listeners: Array<{ event: string; table: string; cb: (payload: any) => void }> = []
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let knownIds = new Set<string>()
  let lastCreatedAt: string | null = null
  let pollCount = 0
  let initialized = false

  const pollMessages = async () => {
    if (document.hidden || useLocalDevFallback) return
    try {
      // Initial baseline: fetch only id & created_at to establish cursor cheaply
      if (!initialized) {
        const res = await fetch('/api/db/messages?fields=id,created_at&order=created_at.desc&limit=50')
        if (!res.ok) return
        const json: any = await res.json()
        const rows: any[] = (json.data || []).slice().reverse()
        knownIds = new Set(rows.map(r => String(r.id)))
        lastCreatedAt = rows.length > 0 ? String(rows[rows.length - 1].created_at) : new Date().toISOString()
        initialized = true
        return
      }

      pollCount++

      // Incremental fetch: only messages newer than lastCreatedAt
      const incRes = await fetch(
        `/api/db/messages?gt.created_at=${encodeURIComponent(lastCreatedAt!)}&order=created_at.asc&limit=50`
      )
      if (incRes.ok) {
        const incJson: any = await incRes.json()
        const newRows: any[] = incJson.data || []
        for (const row of newRows) {
          const id = String(row.id)
          if (!knownIds.has(id)) {
            knownIds.add(id)
            if (knownIds.size > 50) {
              const oldest = knownIds.values().next().value
              if (oldest) knownIds.delete(oldest)
            }
            listeners
              .filter(l => l.table === 'messages' && (l.event === 'INSERT' || l.event === '*'))
              .forEach(l => l.cb({ new: row }))
          }
          if (row.created_at && (!lastCreatedAt || row.created_at > lastCreatedAt)) {
            lastCreatedAt = String(row.created_at)
          }
        }
      }

      // Periodically (every 5th poll = ~20s) reconcile deletions using lightweight id-only query
      if (pollCount % 5 === 0) {
        const delRes = await fetch('/api/db/messages?fields=id&order=created_at.desc&limit=50')
        if (delRes.ok) {
          const delJson: any = await delRes.json()
          const currentIds = new Set<string>((delJson.data || []).map((r: any) => String(r.id)))
          for (const oldId of Array.from(knownIds)) {
            if (!currentIds.has(oldId)) {
              knownIds.delete(oldId)
              listeners
                .filter(l => l.table === 'messages' && (l.event === 'DELETE' || l.event === '*'))
                .forEach(l => l.cb({ old: { id: oldId } }))
            }
          }
        }
      }
    } catch { /* ignore transient network error */ }
  }

  const channelObj: any = {
    name,
    on(_type: string, filter: any, cb: (payload: any) => void) {
      if (filter?.table) {
        listeners.push({ event: filter.event || '*', table: filter.table, cb })
      }
      return channelObj
    },
    subscribe(cb?: (status: string) => void) {
      if (name === 'public:messages' && !pollTimer) {
        pollMessages()
        pollTimer = setInterval(pollMessages, 4000)
      }
      if (cb) setTimeout(() => cb('SUBSCRIBED'), 10)
      return channelObj
    },
    send() { return Promise.resolve('ok') },
    unsubscribe() {
      if (pollTimer) {
        clearInterval(pollTimer)
        pollTimer = null
      }
      return Promise.resolve('ok')
    }
  }
  return channelObj
}

export async function callTradeApi<T = any>(
  action: 'buy' | 'sell' | 'limit-order' | 'cancel-order' | 'fill-order' | 'reset',
  payload: Record<string, any> = {}
): Promise<{ data: T | null; error: string | null; fallback?: boolean }> {
  if (useLocalDevFallback) {
    return { data: null, error: null, fallback: true }
  }
  const token = getStoredToken()
  try {
    const res = await fetch(`/api/trade/${action}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(payload)
    })
    if (import.meta.env.DEV && res.status === 404) {
      useLocalDevFallback = true
      return { data: null, error: null, fallback: true }
    }
    const json: any = await res.json().catch(() => ({}))
    if (!res.ok || json.error) {
      return { data: null, error: json.error || `HTTP ${res.status}` }
    }
    return { data: json as T, error: null }
  } catch (err: any) {
    return { data: null, error: err?.message || 'Network error' }
  }
}

export async function callPredictionsApi<T = any>(
  action: 'place' | 'resolve' | 'delete',
  payload: Record<string, any> = {}
): Promise<{ data: T | null; error: string | null; fallback?: boolean }> {
  if (useLocalDevFallback) {
    return { data: null, error: null, fallback: true }
  }
  const token = getStoredToken()
  try {
    const res = await fetch(`/api/predictions/${action}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(payload)
    })
    if (import.meta.env.DEV && res.status === 404) {
      useLocalDevFallback = true
      return { data: null, error: null, fallback: true }
    }
    const json: any = await res.json().catch(() => ({}))
    if (!res.ok || json.error) {
      return { data: null, error: json.error || `HTTP ${res.status}` }
    }
    return { data: json as T, error: null }
  } catch (err: any) {
    return { data: null, error: err?.message || 'Network error' }
  }
}

export async function wipeDatabaseFromClient(): Promise<{ ok: boolean; error?: string }> {
  if (useLocalDevFallback && import.meta.env.DEV) {
    const tables = ['messages', 'profiles', 'price_alerts', 'portfolio', 'virtual_accounts', 'virtual_portfolio', 'virtual_pending_orders', 'sports_predictions']
    tables.forEach(t => localStorage.removeItem(STORAGE_PREFIX + t))
    return { ok: true }
  }
  const token = getStoredToken()
  const res = await fetch('/api/auth/admin-wipe', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token || ''}` }
  })
  const json: any = await res.json().catch(() => ({}))
  return res.ok ? { ok: true } : { ok: false, error: json.error || 'Failed to wipe database' }
}

export const supabase = {
  auth: d1Auth,
  from: (table: string) => new D1QueryBuilder(table),
  channel: (name: string, _opts?: any) => createChannel(name),
  removeChannel: (ch: any) => {
    if (ch && typeof ch.unsubscribe === 'function') return ch.unsubscribe()
    return Promise.resolve('ok')
  }
}
