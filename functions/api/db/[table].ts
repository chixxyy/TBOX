import { type Env, getAuthUser, isAdminEmail } from '../../_shared/auth'

const TABLE_COLUMNS: Record<string, readonly string[]> = {
  messages: ['id', 'user_id', 'user_name', 'avatar', 'text', 'news_share', 'created_at'],
  profiles: ['id', 'full_name', 'avatar_url', 'bio', 'updated_at'],
  price_alerts: ['id', 'user_id', 'symbol', 'target_price', 'condition', 'triggered', 'created_at'],
  portfolio: ['id', 'user_id', 'symbol', 'amount', 'entry_price', 'created_at'],
  virtual_accounts: ['user_id', 'cash', 'updated_at'],
  virtual_portfolio: ['id', 'user_id', 'symbol', 'amount', 'entry_price', 'created_at'],
  virtual_pending_orders: ['id', 'user_id', 'symbol', 'type', 'amount', 'limit_price', 'created_at'],
  sports_predictions: [
    'id',
    'user_id',
    'match_id',
    'sport_type',
    'home_team',
    'away_team',
    'commence_time',
    'predicted_outcome',
    'status',
    'home_score',
    'away_score',
    'created_at'
  ]
}

const PUBLIC_READ_TABLES = new Set(['messages', 'profiles'])
const SERVER_MANAGED_WRITE_TABLES = new Set([
  'virtual_accounts',
  'virtual_portfolio',
  'virtual_pending_orders',
  'sports_predictions'
])

function serializeValue(table: string, col: string, val: any) {
  if (table === 'messages' && col === 'news_share') {
    if (val === null || val === undefined) return null
    return typeof val === 'string' ? val : JSON.stringify(val)
  }
  if (table === 'price_alerts' && col === 'triggered') {
    return val ? 1 : 0
  }
  return val
}

function deserializeRow(table: string, row: any) {
  if (!row) return row
  const out = { ...row }
  if (table === 'messages' && typeof out.news_share === 'string') {
    try {
      out.news_share = JSON.parse(out.news_share)
    } catch {
      out.news_share = null
    }
  }
  if (table === 'price_alerts' && out.triggered !== undefined) {
    out.triggered = Boolean(out.triggered)
  }
  return out
}

export const onRequest = async (ctx: { request: Request; env: Env; params: { table?: string } }) => {
  const { request, env, params } = ctx
  const table = params.table || ''
  const allowedCols = TABLE_COLUMNS[table]

  if (!allowedCols) {
    return Response.json({ error: `Table '${table}' is not allowed` }, { status: 400 })
  }
  if (!env.DB) {
    return Response.json({ error: 'D1 database binding (DB) is missing.' }, { status: 500 })
  }

  const authUser = await getAuthUser(request, env)
  const isAdmin = isAdminEmail(authUser?.email)

  if (!PUBLIC_READ_TABLES.has(table) || request.method !== 'GET') {
    if (!authUser) {
      return Response.json({ data: null, error: { message: 'Unauthorized' } }, { status: 401 })
    }
  }

  if (request.method !== 'GET' && SERVER_MANAGED_WRITE_TABLES.has(table)) {
    return Response.json(
      { data: null, error: { message: 'Direct writes to virtual trading tables are forbidden; use /api/trade/*' } },
      { status: 403 }
    )
  }

  const url = new URL(request.url)

  // Parse query filters: eq.<col>=<val> and gt.<col>=<val>
  const filters: Array<{ col: string; op: '=' | '>'; val: string }> = []
  for (const [k, v] of url.searchParams.entries()) {
    if (k.startsWith('eq.')) {
      const col = k.slice(3)
      if (allowedCols.includes(col)) {
        filters.push({ col, op: '=', val: v })
      }
    } else if (k.startsWith('gt.') && request.method === 'GET') {
      const col = k.slice(3)
      if (allowedCols.includes(col)) {
        filters.push({ col, op: '>', val: v })
      }
    }
  }

  // Enforce ownership for private tables
  const ownerCol = table === 'profiles' ? 'id' : 'user_id'
  const enforceUserScope = () => {
    if (!authUser) return
    if (table === 'messages' && isAdmin) return
    if (table === 'profiles' && request.method === 'GET') return
    if (table === 'messages' && request.method === 'GET') return
    // Strip client-supplied owner filter and force authenticated user id
    for (let i = filters.length - 1; i >= 0; i--) {
      if (filters[i]!.col === ownerCol) filters.splice(i, 1)
    }
    filters.push({ col: ownerCol, op: '=', val: authUser.id })
  }

  // GET: SELECT
  if (request.method === 'GET') {
    enforceUserScope()
    const whereParts = filters.map(f => `${f.col} ${f.op} ?`)
    const bindVals: any[] = filters.map(f => f.val)

    const fieldsParam = url.searchParams.get('fields')
    const selectCols = fieldsParam
      ? fieldsParam
          .split(',')
          .map(s => s.trim())
          .filter(c => allowedCols.includes(c))
      : []
    const projection = selectCols.length > 0 ? selectCols.join(', ') : '*'

    let sql = `SELECT ${projection} FROM ${table}`
    if (whereParts.length > 0) sql += ` WHERE ${whereParts.join(' AND ')}`

    const orderParam = url.searchParams.get('order')
    if (orderParam) {
      const [orderCol, dir] = orderParam.split('.')
      if (orderCol && allowedCols.includes(orderCol)) {
        sql += ` ORDER BY ${orderCol} ${dir === 'desc' ? 'DESC' : 'ASC'}`
      }
    }

    const limitParam = Number(url.searchParams.get('limit'))
    if (Number.isInteger(limitParam) && limitParam > 0 && limitParam <= 500) {
      sql += ` LIMIT ${limitParam}`
    }

    const res = await env.DB.prepare(sql).bind(...bindVals).all()
    const rows = (res.results || []).map(r => deserializeRow(table, r))
    return Response.json({ data: rows, error: null, count: rows.length })
  }

  // POST: INSERT
  if (request.method === 'POST') {
    const body: any = await request.json().catch(() => ({}))
    const items = Array.isArray(body) ? body : [body]
    const insertedRows: any[] = []
    const nowIso = new Date().toISOString()

    for (const rawItem of items) {
      const row: Record<string, any> = {}
      for (const col of allowedCols) {
        if (rawItem[col] !== undefined) {
          row[col] = serializeValue(table, col, rawItem[col])
        }
      }

      if (allowedCols.includes('id') && !row.id) {
        row.id = crypto.randomUUID()
      }
      if (allowedCols.includes('created_at') && !row.created_at) {
        row.created_at = nowIso
      }
      if (allowedCols.includes('updated_at') && !row.updated_at) {
        row.updated_at = nowIso
      }

      // Force authenticated user ownership
      if (table === 'profiles') {
        row.id = authUser!.id
      } else if (allowedCols.includes('user_id')) {
        row.user_id = authUser!.id
      }

      const cols = Object.keys(row)
      const placeholders = cols.map(() => '?').join(', ')
      const vals = cols.map(c => row[c])

      await env.DB.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`).bind(...vals).run()
      insertedRows.push(deserializeRow(table, row))
    }

    return Response.json({ data: Array.isArray(body) ? insertedRows : insertedRows[0], error: null })
  }

  // PATCH: UPDATE
  if (request.method === 'PATCH') {
    enforceUserScope()
    if (filters.length === 0) {
      return Response.json({ data: null, error: { message: 'Missing update filter' } }, { status: 400 })
    }

    const body: any = await request.json().catch(() => ({}))
    const updates: Record<string, any> = {}
    for (const col of allowedCols) {
      if (col === 'id' || col === 'user_id' || col === 'created_at') continue
      if (body[col] !== undefined) {
        updates[col] = serializeValue(table, col, body[col])
      }
    }
    if (allowedCols.includes('updated_at') && updates.updated_at === undefined) {
      updates.updated_at = new Date().toISOString()
    }

    const setCols = Object.keys(updates)
    if (setCols.length === 0) {
      return Response.json({ data: null, error: { message: 'No valid update fields' } }, { status: 400 })
    }

    const setClause = setCols.map(c => `${c} = ?`).join(', ')
    const whereClause = filters.map(f => `${f.col} = ?`).join(' AND ')
    const bindVals = [...setCols.map(c => updates[c]), ...filters.map(f => f.val)]

    const res = await env.DB.prepare(`UPDATE ${table} SET ${setClause} WHERE ${whereClause}`).bind(...bindVals).run()
    return Response.json({ data: null, error: null, count: res.meta?.changes || 0 })
  }

  // DELETE
  if (request.method === 'DELETE') {
    enforceUserScope()
    if (filters.length === 0) {
      return Response.json({ data: null, error: { message: 'Missing delete filter' } }, { status: 400 })
    }
    const whereClause = filters.map(f => `${f.col} = ?`).join(' AND ')
    const bindVals = filters.map(f => f.val)
    const res = await env.DB.prepare(`DELETE FROM ${table} WHERE ${whereClause}`).bind(...bindVals).run()
    return Response.json({ data: null, error: null, count: res.meta?.changes || 0 })
  }

  return Response.json({ error: 'Method not allowed' }, { status: 405 })
}
