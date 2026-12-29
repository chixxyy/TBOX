import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string

const rawSupabase = createClient(supabaseUrl || 'https://placeholder.supabase.co', supabaseAnonKey || 'placeholder')

// ============================================================================
// LOCAL FALLBACK ENGINE (Auto-engages when Supabase project is paused/expired)
// ============================================================================

const STORAGE_PREFIX = 'tbox_local_db_'
const SESSION_KEY = 'tbox_local_auth_session'
const USERS_KEY = 'tbox_local_auth_users'

interface LocalUser {
  id: string
  email: string
  password: string
  user_metadata: {
    full_name: string
    nickname?: string
    avatar_url: string
  }
}

// Dev-only password: in production builds this is a random value nobody knows,
// so the seeded local admins can't be logged into from a deployed site.
const LOCAL_DEFAULT_PASSWORD: string = import.meta.env.DEV
  ? 'admin1234'
  : (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Math.random()))

const DEFAULT_ADMIN: LocalUser = {
  id: '00000000-0000-4000-a000-000000000001',
  email: 'a27976566@gmail.com',
  password: LOCAL_DEFAULT_PASSWORD,
  user_metadata: {
    full_name: 'Admin',
    nickname: 'Admin',
    avatar_url: 'https://ui-avatars.com/api/?name=Admin&background=3b82f6&color=fff&rounded=true'
  }
}

const SECONDARY_ADMIN: LocalUser = {
  id: '00000000-0000-4000-a000-000000000002',
  email: 'admin@tradingbox.com',
  password: LOCAL_DEFAULT_PASSWORD,
  user_metadata: {
    full_name: 'Admin',
    nickname: 'Admin',
    avatar_url: 'https://ui-avatars.com/api/?name=Admin&background=6366f1&color=fff&rounded=true'
  }
}

function getLocalUsers(): LocalUser[] {
  try {
    const raw = localStorage.getItem(USERS_KEY)
    if (raw) {
      const parsed: LocalUser[] = JSON.parse(raw)
      // Ensure default admins always exist
      for (const admin of [DEFAULT_ADMIN, SECONDARY_ADMIN]) {
        if (!parsed.some(u => u.email.toLowerCase() === admin.email.toLowerCase())) {
          parsed.push(admin)
        }
      }
      return parsed
    }
  } catch { /* ignore */ }
  const initial = [DEFAULT_ADMIN, SECONDARY_ADMIN]
  localStorage.setItem(USERS_KEY, JSON.stringify(initial))
  return initial
}

function saveLocalUsers(users: LocalUser[]) {
  localStorage.setItem(USERS_KEY, JSON.stringify(users))
}

function getTable(table: string): any[] {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + table)
    return raw ? JSON.parse(raw) : []
  } catch {
    return []
  }
}

function saveTable(table: string, rows: any[]) {
  localStorage.setItem(STORAGE_PREFIX + table, JSON.stringify(rows))
}

export function wipeLocalDatabase() {
  const tables = [
    'messages',
    'profiles',
    'price_alerts',
    'portfolio',
    'virtual_accounts',
    'virtual_portfolio',
    'virtual_pending_orders',
    'sports_predictions'
  ]
  tables.forEach(t => localStorage.removeItem(STORAGE_PREFIX + t))
  localStorage.setItem(USERS_KEY, JSON.stringify([DEFAULT_ADMIN, SECONDARY_ADMIN]))
}

// Initialize clean default admin users if not initialized
getLocalUsers()

const authListeners = new Set<(event: string, session: any) => void>()

function buildSession(user: LocalUser) {
  return {
    access_token: 'local-token-' + user.id,
    token_type: 'bearer',
    expires_in: 360000,
    refresh_token: 'local-refresh-' + user.id,
    user: {
      id: user.id,
      email: user.email,
      role: 'authenticated',
      user_metadata: user.user_metadata
    }
  }
}

function getLocalSession(): any {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function setLocalSession(session: any, eventName = 'SIGNED_IN') {
  if (session) {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
  } else {
    localStorage.removeItem(SESSION_KEY)
  }
  authListeners.forEach(cb => {
    try { cb(eventName, session) } catch { /* ignore */ }
  })
}

function isNetworkFailure(err: any): boolean {
  if (!err) return false
  const msg = String(err.message || err || '').toLowerCase()
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('load failed') ||
    msg.includes('enotfound') ||
    msg.includes('err_name_not_resolved') ||
    msg.includes('fetch')
  )
}

// Track whether remote Supabase is unreachable so we don't wait for DNS timeout on every query
let isOfflineMode = false

async function withTimeout<T>(promise: Promise<T>, ms = 1500): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Failed to fetch (timeout)')), ms)
  })
  try {
    return await Promise.race([promise, timeoutPromise])
  } finally {
    clearTimeout(timer!)
  }
}

class LocalQueryBuilder {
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

  select(_columns = '*', _opts?: { count?: string }) {
    return this
  }

  insert(data: any) {
    this.op = 'insert'
    this.payload = data
    return this
  }

  update(data: any) {
    this.op = 'update'
    this.payload = data
    return this
  }

  delete(_opts?: { count?: string }) {
    this.op = 'delete'
    return this
  }

  eq(col: string, val: any) {
    this.filters.push((row) => String(row[col]) === String(val))
    return this
  }

  order(col: string, opts?: { ascending?: boolean }) {
    this.orderField = col
    this.orderAsc = opts?.ascending ?? true
    return this
  }

  limit(n: number) {
    this.limitCount = n
    return this
  }

  single() {
    this.isSingle = true
    return this
  }

  maybeSingle() {
    this.isMaybeSingle = true
    return this
  }

  private executeLocal(): { data: any; error: any; count?: number } {
    let rows = getTable(this.table)

    if (this.op === 'select') {
      let matched = rows.filter(r => this.filters.every(fn => fn(r)))
      if (this.orderField) {
        const f = this.orderField
        const asc = this.orderAsc
        matched.sort((a, b) => {
          if (a[f] < b[f]) return asc ? -1 : 1
          if (a[f] > b[f]) return asc ? 1 : -1
          return 0
        })
      }
      if (this.limitCount !== null) {
        matched = matched.slice(0, this.limitCount)
      }
      if (this.isSingle) {
        if (matched.length === 0) {
          return { data: null, error: { code: 'PGRST116', message: 'No rows found' } }
        }
        return { data: matched[0], error: null }
      }
      if (this.isMaybeSingle) {
        return { data: matched[0] || null, error: null }
      }
      return { data: matched, error: null, count: matched.length }
    }

    if (this.op === 'insert') {
      const items = Array.isArray(this.payload) ? this.payload : [this.payload]
      const nowIso = new Date().toISOString()
      const inserted = items.map(item => ({
        id: item.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2, 11)),
        created_at: item.created_at || nowIso,
        ...item
      }))
      rows.push(...inserted)
      saveTable(this.table, rows)
      const ret = this.isSingle || this.isMaybeSingle ? inserted[0] : inserted
      return { data: ret, error: null, count: inserted.length }
    }

    if (this.op === 'update') {
      let updatedCount = 0
      const updatedRows: any[] = []
      rows = rows.map(r => {
        if (this.filters.every(fn => fn(r))) {
          updatedCount++
          const next = { ...r, ...this.payload }
          updatedRows.push(next)
          return next
        }
        return r
      })
      saveTable(this.table, rows)
      const ret = this.isSingle || this.isMaybeSingle ? (updatedRows[0] || null) : updatedRows
      return { data: ret, error: null, count: updatedCount }
    }

    if (this.op === 'delete') {
      const before = rows.length
      const remaining = rows.filter(r => !this.filters.every(fn => fn(r)))
      const deletedCount = before - remaining.length
      saveTable(this.table, remaining)
      return { data: null, error: null, count: deletedCount }
    }

    return { data: null, error: null }
  }

  then<TResult1 = any, TResult2 = never>(
    onfulfilled?: ((value: { data: any; error: any; count?: number }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    const res = this.executeLocal()
    return Promise.resolve(res).then(onfulfilled, onrejected)
  }
}

// Hybrid Query Builder: tries remote Supabase first unless offline mode is active
function createHybridFrom(table: string) {
  if (isOfflineMode || getLocalSession()?.access_token?.startsWith('local-token-')) {
    return new LocalQueryBuilder(table)
  }

  const localBuilder = new LocalQueryBuilder(table)
  let remoteBuilder: any = rawSupabase.from(table)

  const proxy: any = new Proxy(localBuilder, {
    get(target, prop: string) {
      if (prop === 'then') {
        return (onfulfilled?: any, onrejected?: any) => {
          return withTimeout(Promise.resolve(remoteBuilder), 1500)
            .then((res: any) => {
              if (res?.error && isNetworkFailure(res.error)) {
                isOfflineMode = true
                return (target as any).then(onfulfilled, onrejected)
              }
              return onfulfilled ? onfulfilled(res) : res
            })
            .catch((err: any) => {
              if (isNetworkFailure(err)) {
                isOfflineMode = true
                return (target as any).then(onfulfilled, onrejected)
              }
              return onrejected ? onrejected(err) : Promise.reject(err)
            })
        }
      }

      const value = (target as any)[prop]
      if (typeof value === 'function') {
        return (...args: any[]) => {
          value.apply(target, args)
          if (remoteBuilder && typeof remoteBuilder[prop] === 'function') {
            remoteBuilder = remoteBuilder[prop](...args)
          }
          return proxy
        }
      }
      return value
    }
  })

  return proxy
}

// Hybrid Auth Wrapper
const hybridAuth = {
  async getSession() {
    const localSess = getLocalSession()
    if (localSess) {
      return { data: { session: localSess }, error: null }
    }
    if (isOfflineMode) {
      return { data: { session: null }, error: null }
    }
    try {
      const res = await withTimeout(rawSupabase.auth.getSession(), 1500)
      if (res.error && isNetworkFailure(res.error)) {
        isOfflineMode = true
        return { data: { session: localSess }, error: null }
      }
      return res
    } catch {
      isOfflineMode = true
      return { data: { session: localSess }, error: null }
    }
  },

  async getUser() {
    const localSess = getLocalSession()
    if (localSess?.user) {
      return { data: { user: localSess.user }, error: null }
    }
    if (isOfflineMode) {
      return { data: { user: null }, error: null }
    }
    try {
      return await rawSupabase.auth.getUser()
    } catch {
      isOfflineMode = true
      return { data: { user: null }, error: null }
    }
  },

  async signInWithPassword({ email, password }: { email: string; password: string }) {
    const cleanEmail = email.trim().toLowerCase()

    // Always allow instant login if matching local users (or when Supabase is offline/expired)
    if (!isOfflineMode) {
      try {
        const res = await withTimeout(rawSupabase.auth.signInWithPassword({ email, password }), 1500)
        if (!res.error && res.data.session) {
          return res
        }
        if (res.error && isNetworkFailure(res.error)) {
          isOfflineMode = true
        } else if (res.error) {
          // Check if it's our seeded local admin before failing
          const users = getLocalUsers()
          const found = users.find(u => u.email.toLowerCase() === cleanEmail && u.password === password)
          if (!found) return res
        }
      } catch {
        isOfflineMode = true
      }
    }

    const users = getLocalUsers()
    const user = users.find(u => u.email.toLowerCase() === cleanEmail && u.password === password)
    if (!user) {
      return { data: { user: null, session: null }, error: new Error('Invalid login credentials') }
    }

    const session = buildSession(user)
    setLocalSession(session, 'SIGNED_IN')
    return { data: { user: session.user, session }, error: null }
  },

  async signUp({ email, password, options }: { email: string; password: string; options?: any }) {
    const cleanEmail = email.trim().toLowerCase()

    if (!isOfflineMode) {
      try {
        const res = await rawSupabase.auth.signUp({ email, password, options })
        if (!res.error) return res
        if (isNetworkFailure(res.error)) {
          isOfflineMode = true
        } else {
          return res
        }
      } catch {
        isOfflineMode = true
      }
    }

    const users = getLocalUsers()
    if (users.some(u => u.email.toLowerCase() === cleanEmail)) {
      return { data: { user: null, session: null }, error: new Error('User already registered') }
    }

    const newUser: LocalUser = {
      id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'user-' + Date.now(),
      email: email.trim(),
      password,
      user_metadata: {
        full_name: options?.data?.full_name || email.split('@')[0] || 'User',
        nickname: options?.data?.full_name || email.split('@')[0] || 'User',
        avatar_url: options?.data?.avatar_url || `https://ui-avatars.com/api/?name=${encodeURIComponent(email.split('@')[0] || 'U')}&background=random`
      }
    }
    users.push(newUser)
    saveLocalUsers(users)

    const session = buildSession(newUser)
    setLocalSession(session, 'SIGNED_IN')
    return { data: { user: session.user, session }, error: null }
  },

  async updateUser({ password }: { password?: string }) {
    const localSess = getLocalSession()
    if (localSess?.user && password) {
      const users = getLocalUsers()
      const idx = users.findIndex(u => u.id === localSess.user.id || u.email.toLowerCase() === localSess.user.email.toLowerCase())
      if (idx !== -1 && users[idx]) {
        users[idx].password = password
        saveLocalUsers(users)
      }
      return { data: { user: localSess.user }, error: null }
    }
    return rawSupabase.auth.updateUser({ password })
  },

  async resetPasswordForEmail(email: string, options?: any) {
    if (!isOfflineMode) {
      try {
        const res = await rawSupabase.auth.resetPasswordForEmail(email, options)
        if (!res.error) return res
      } catch {
        isOfflineMode = true
      }
    }
    // In local fallback mode (dev only), reset password to the dev default
    const users = getLocalUsers()
    const target = users.find(u => u.email.toLowerCase() === email.trim().toLowerCase())
    if (target) {
      if (import.meta.env.DEV) target.password = LOCAL_DEFAULT_PASSWORD
      saveLocalUsers(users)
    }
    return { data: {}, error: null }
  },

  async signOut() {
    setLocalSession(null, 'SIGNED_OUT')
    if (!isOfflineMode) {
      try {
        await rawSupabase.auth.signOut()
      } catch {
        isOfflineMode = true
      }
    }
    return { error: null }
  },

  onAuthStateChange(callback: (event: string, session: any) => void) {
    authListeners.add(callback)
    const sub = rawSupabase.auth.onAuthStateChange((event, session) => {
      if (!getLocalSession()) {
        callback(event, session)
      }
    })
    return {
      data: {
        subscription: {
          unsubscribe: () => {
            authListeners.delete(callback)
            sub.data.subscription.unsubscribe()
          }
        }
      }
    }
  }
}

function createMockChannel(name: string) {
  const channelObj: any = {
    name,
    on() { return channelObj },
    subscribe(cb?: (status: string) => void) {
      if (cb) setTimeout(() => cb('SUBSCRIBED'), 10)
      return channelObj
    },
    send() { return Promise.resolve('ok') },
    unsubscribe() { return Promise.resolve('ok') }
  }
  return channelObj
}

export const supabase = {
  auth: hybridAuth,
  from: (table: string) => createHybridFrom(table),
  channel: (name: string, opts?: any) => {
    if (isOfflineMode || getLocalSession()?.access_token?.startsWith('local-token-')) {
      return createMockChannel(name)
    }
    try {
      return rawSupabase.channel(name, opts)
    } catch {
      return createMockChannel(name)
    }
  },
  removeChannel: (ch: any) => {
    if (!ch || isOfflineMode) return Promise.resolve('ok')
    try {
      return rawSupabase.removeChannel(ch)
    } catch {
      return Promise.resolve('ok')
    }
  }
} as unknown as SupabaseClient
