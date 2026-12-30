import { type Env, getAuthUser } from '../../_shared/auth'

const EPSILON = 1e-9

function cleanPositive(val: unknown): number | null {
  const n = Number(val)
  return Number.isFinite(n) && n > 0 ? n : null
}

async function getAccountCash(env: Env, userId: string): Promise<number> {
  const row = await env.DB.prepare('SELECT cash FROM virtual_accounts WHERE user_id = ?')
    .bind(userId)
    .first<{ cash: number }>()
  if (row) return Number(row.cash)
  const nowIso = new Date().toISOString()
  await env.DB.prepare('INSERT INTO virtual_accounts (user_id, cash, updated_at) VALUES (?, ?, ?)')
    .bind(userId, 100000, nowIso)
    .run()
  return 100000
}

export const onRequestPost = async (ctx: { request: Request; env: Env; params: { action?: string } }) => {
  const { request, env, params } = ctx
  const action = params.action

  if (!env.DB) {
    return Response.json({ error: 'D1 database binding (DB) is missing.' }, { status: 500 })
  }

  const authUser = await getAuthUser(request, env)
  if (!authUser) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const body: any = await request.json().catch(() => ({}))
  const nowIso = new Date().toISOString()
  const userId = authUser.id

  if (action === 'buy') {
    const symbol = String(body.symbol || '').trim().toUpperCase()
    const amount = cleanPositive(body.amount)
    const price = cleanPositive(body.price)
    if (!symbol || !amount || !price) {
      return Response.json({ error: 'Invalid symbol, amount, or price' }, { status: 400 })
    }

    const cash = await getAccountCash(env, userId)
    const cost = amount * price
    if (cost > cash + EPSILON) {
      return Response.json({ error: 'Insufficient virtual cash' }, { status: 400 })
    }
    const newCash = Math.max(0, cash - cost)

    const existing = await env.DB.prepare(
      'SELECT id, amount, entry_price FROM virtual_portfolio WHERE user_id = ? AND symbol = ?'
    )
      .bind(userId, symbol)
      .first<{ id: string; amount: number; entry_price: number }>()

    if (existing) {
      const totalAmount = Number(existing.amount) + amount
      const avgPrice = (Number(existing.entry_price) * Number(existing.amount) + price * amount) / totalAmount
      await env.DB.batch([
        env.DB.prepare('UPDATE virtual_accounts SET cash = ?, updated_at = ? WHERE user_id = ?').bind(
          newCash,
          nowIso,
          userId
        ),
        env.DB.prepare('UPDATE virtual_portfolio SET amount = ?, entry_price = ? WHERE id = ? AND user_id = ?').bind(
          totalAmount,
          avgPrice,
          existing.id,
          userId
        )
      ])
      return Response.json({
        cash: newCash,
        holding: { id: existing.id, symbol, amount: totalAmount, entryPrice: avgPrice }
      })
    }

    const holdingId = crypto.randomUUID()
    await env.DB.batch([
      env.DB.prepare('UPDATE virtual_accounts SET cash = ?, updated_at = ? WHERE user_id = ?').bind(
        newCash,
        nowIso,
        userId
      ),
      env.DB.prepare(
        'INSERT INTO virtual_portfolio (id, user_id, symbol, amount, entry_price, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).bind(holdingId, userId, symbol, amount, price, nowIso)
    ])
    return Response.json({
      cash: newCash,
      holding: { id: holdingId, symbol, amount, entryPrice: price }
    })
  }

  if (action === 'sell') {
    const symbol = String(body.symbol || '').trim().toUpperCase()
    const amount = cleanPositive(body.amount)
    const price = cleanPositive(body.price)
    if (!symbol || !amount || !price) {
      return Response.json({ error: 'Invalid symbol, amount, or price' }, { status: 400 })
    }

    const existing = await env.DB.prepare(
      'SELECT id, amount, entry_price FROM virtual_portfolio WHERE user_id = ? AND symbol = ?'
    )
      .bind(userId, symbol)
      .first<{ id: string; amount: number; entry_price: number }>()

    if (!existing || Number(existing.amount) + EPSILON < amount) {
      return Response.json({ error: 'Insufficient holding amount' }, { status: 400 })
    }

    const cash = await getAccountCash(env, userId)
    const newCash = cash + amount * price
    const remaining = Number(existing.amount) - amount

    if (remaining <= EPSILON) {
      await env.DB.batch([
        env.DB.prepare('UPDATE virtual_accounts SET cash = ?, updated_at = ? WHERE user_id = ?').bind(
          newCash,
          nowIso,
          userId
        ),
        env.DB.prepare('DELETE FROM virtual_portfolio WHERE id = ? AND user_id = ?').bind(existing.id, userId)
      ])
      return Response.json({ cash: newCash, holding: null })
    }

    await env.DB.batch([
      env.DB.prepare('UPDATE virtual_accounts SET cash = ?, updated_at = ? WHERE user_id = ?').bind(
        newCash,
        nowIso,
        userId
      ),
      env.DB.prepare('UPDATE virtual_portfolio SET amount = ? WHERE id = ? AND user_id = ?').bind(
        remaining,
        existing.id,
        userId
      )
    ])
    return Response.json({
      cash: newCash,
      holding: { id: existing.id, symbol, amount: remaining, entryPrice: Number(existing.entry_price) }
    })
  }

  if (action === 'limit-order') {
    const symbol = String(body.symbol || '').trim().toUpperCase()
    const type = body.type === 'buy' || body.type === 'sell' ? body.type : null
    const amount = cleanPositive(body.amount)
    const limitPrice = cleanPositive(body.limitPrice)
    if (!symbol || !type || !amount || !limitPrice) {
      return Response.json({ error: 'Invalid limit order parameters' }, { status: 400 })
    }

    const orderId = crypto.randomUUID()

    if (type === 'buy') {
      const cash = await getAccountCash(env, userId)
      const cost = amount * limitPrice
      if (cost > cash + EPSILON) {
        return Response.json({ error: 'Insufficient virtual cash' }, { status: 400 })
      }
      const newCash = Math.max(0, cash - cost)
      await env.DB.batch([
        env.DB.prepare('UPDATE virtual_accounts SET cash = ?, updated_at = ? WHERE user_id = ?').bind(
          newCash,
          nowIso,
          userId
        ),
        env.DB.prepare(
          'INSERT INTO virtual_pending_orders (id, user_id, symbol, type, amount, limit_price, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        ).bind(orderId, userId, symbol, type, amount, limitPrice, nowIso)
      ])
      return Response.json({
        cash: newCash,
        order: { id: orderId, symbol, type, amount, limitPrice, createdAt: Date.parse(nowIso) }
      })
    }

    const existing = await env.DB.prepare(
      'SELECT id, amount, entry_price FROM virtual_portfolio WHERE user_id = ? AND symbol = ?'
    )
      .bind(userId, symbol)
      .first<{ id: string; amount: number; entry_price: number }>()

    if (!existing || Number(existing.amount) + EPSILON < amount) {
      return Response.json({ error: 'Insufficient holding amount' }, { status: 400 })
    }

    const remaining = Number(existing.amount) - amount
    const portStmt =
      remaining <= EPSILON
        ? env.DB.prepare('DELETE FROM virtual_portfolio WHERE id = ? AND user_id = ?').bind(existing.id, userId)
        : env.DB.prepare('UPDATE virtual_portfolio SET amount = ? WHERE id = ? AND user_id = ?').bind(
            remaining,
            existing.id,
            userId
          )

    await env.DB.batch([
      portStmt,
      env.DB.prepare(
        'INSERT INTO virtual_pending_orders (id, user_id, symbol, type, amount, limit_price, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).bind(orderId, userId, symbol, type, amount, limitPrice, nowIso)
    ])

    return Response.json({
      holding:
        remaining <= EPSILON
          ? null
          : { id: existing.id, symbol, amount: remaining, entryPrice: Number(existing.entry_price) },
      order: { id: orderId, symbol, type, amount, limitPrice, createdAt: Date.parse(nowIso) }
    })
  }

  if (action === 'cancel-order' || action === 'fill-order') {
    const orderId = String(body.orderId || '').trim()
    if (!orderId) {
      return Response.json({ error: 'Missing orderId' }, { status: 400 })
    }

    const order = await env.DB.prepare(
      'SELECT id, symbol, type, amount, limit_price FROM virtual_pending_orders WHERE id = ? AND user_id = ?'
    )
      .bind(orderId, userId)
      .first<{ id: string; symbol: string; type: 'buy' | 'sell'; amount: number; limit_price: number }>()

    if (!order) {
      return Response.json({ error: 'Order not found' }, { status: 404 })
    }

    const delStmt = env.DB.prepare('DELETE FROM virtual_pending_orders WHERE id = ? AND user_id = ?').bind(
      orderId,
      userId
    )
    const upperSymbol = order.symbol.toUpperCase()
    const amount = Number(order.amount)
    const limitPrice = Number(order.limit_price)

    const shouldCreditCash =
      (action === 'cancel-order' && order.type === 'buy') ||
      (action === 'fill-order' && order.type === 'sell')

    if (shouldCreditCash) {
      const cash = await getAccountCash(env, userId)
      const newCash = cash + amount * limitPrice
      await env.DB.batch([
        delStmt,
        env.DB.prepare('UPDATE virtual_accounts SET cash = ?, updated_at = ? WHERE user_id = ?').bind(
          newCash,
          nowIso,
          userId
        )
      ])
      return Response.json({ orderId, cash: newCash })
    }

    // Otherwise credit virtual_portfolio (cancel sell OR fill buy)
    const existing = await env.DB.prepare(
      'SELECT id, amount, entry_price FROM virtual_portfolio WHERE user_id = ? AND symbol = ?'
    )
      .bind(userId, upperSymbol)
      .first<{ id: string; amount: number; entry_price: number }>()

    if (existing) {
      const totalAmount = Number(existing.amount) + amount
      const avgPrice =
        action === 'fill-order'
          ? (Number(existing.entry_price) * Number(existing.amount) + limitPrice * amount) / totalAmount
          : Number(existing.entry_price)
      await env.DB.batch([
        delStmt,
        env.DB.prepare('UPDATE virtual_portfolio SET amount = ?, entry_price = ? WHERE id = ? AND user_id = ?').bind(
          totalAmount,
          avgPrice,
          existing.id,
          userId
        )
      ])
      return Response.json({
        orderId,
        holding: { id: existing.id, symbol: upperSymbol, amount: totalAmount, entryPrice: avgPrice }
      })
    }

    const holdingId = crypto.randomUUID()
    await env.DB.batch([
      delStmt,
      env.DB.prepare(
        'INSERT INTO virtual_portfolio (id, user_id, symbol, amount, entry_price, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).bind(holdingId, userId, upperSymbol, amount, limitPrice, nowIso)
    ])
    return Response.json({
      orderId,
      holding: { id: holdingId, symbol: upperSymbol, amount, entryPrice: limitPrice }
    })
  }

  if (action === 'reset') {
    await getAccountCash(env, userId)
    await env.DB.batch([
      env.DB.prepare('UPDATE virtual_accounts SET cash = 100000, updated_at = ? WHERE user_id = ?').bind(
        nowIso,
        userId
      ),
      env.DB.prepare('DELETE FROM virtual_portfolio WHERE user_id = ?').bind(userId),
      env.DB.prepare('DELETE FROM virtual_pending_orders WHERE user_id = ?').bind(userId)
    ])
    return Response.json({ cash: 100000 })
  }

  return Response.json({ error: 'Unknown trade action' }, { status: 404 })
}
