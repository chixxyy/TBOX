import { type Env } from '../_shared/auth'

const ENDPOINT_MAP: Record<string, { path: string; ttl: number }> = {
  quote: { path: '/quote', ttl: 15 },
  news: { path: '/news', ttl: 60 },
  metric: { path: '/stock/metric', ttl: 300 },
  earnings_calendar: { path: '/calendar/earnings', ttl: 3600 },
  earnings_surprises: { path: '/stock/earnings', ttl: 3600 }
}

const ALLOWED_PARAMS = new Set(['symbol', 'category', 'metric', 'from', 'to', 'limit'])

export const onRequestGet = async (ctx: { request: Request; env: Env }) => {
  const url = new URL(ctx.request.url)
  const endpoint = url.searchParams.get('endpoint') || ''
  const spec = ENDPOINT_MAP[endpoint]

  if (!spec) {
    return Response.json({ error: 'Invalid Finnhub endpoint' }, { status: 400 })
  }

  const rawTokens = ctx.env.FINNHUB_TOKEN || ctx.env.VITE_FINNHUB_TOKEN || ''
  const tokens = rawTokens.split(',').map(t => t.trim()).filter(Boolean)
  if (tokens.length === 0) {
    return Response.json({ error: 'FINNHUB_TOKEN is not configured.' }, { status: 500 })
  }

  const upstreamParams = new URLSearchParams()
  for (const [k, v] of url.searchParams.entries()) {
    if (ALLOWED_PARAMS.has(k)) upstreamParams.set(k, v)
  }

  const startIdx = Math.floor(Math.random() * tokens.length)
  for (let attempt = 0; attempt < Math.min(tokens.length, 3); attempt++) {
    const token = tokens[(startIdx + attempt) % tokens.length]!
    upstreamParams.set('token', token)
    const target = `https://finnhub.io/api/v1${spec.path}?${upstreamParams.toString()}`

    try {
      const upstream = await fetch(target, { headers: { Accept: 'application/json' } })
      if (upstream.status === 429 && attempt < tokens.length - 1) {
        continue
      }
      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => '')
        return Response.json({ error: `Finnhub error: ${errText || upstream.status}` }, { status: upstream.status })
      }
      const data = await upstream.json()
      return Response.json(data, {
        headers: {
          'Cache-Control': `public, s-maxage=${spec.ttl}, stale-while-revalidate=${spec.ttl * 2}`
        }
      })
    } catch {
      if (attempt === Math.min(tokens.length, 3) - 1) {
        return Response.json({ error: 'Failed to fetch Finnhub' }, { status: 502 })
      }
    }
  }

  return Response.json({ error: 'Finnhub rate limited' }, { status: 429 })
}
