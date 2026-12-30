// Cloudflare Pages Function: proxy /yfinance/* -> https://query1.finance.yahoo.com/*
export const onRequestGet = async (ctx: { request: Request; params: { path?: string | string[] } }) => {
  const url = new URL(ctx.request.url)
  const segments = Array.isArray(ctx.params.path) ? ctx.params.path : ctx.params.path ? [ctx.params.path] : []
  const target = `https://query1.finance.yahoo.com/${segments.join('/')}${url.search}`

  try {
    const upstream = await fetch(target, {
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }
    })
    const headers = new Headers()
    headers.set('Content-Type', upstream.headers.get('Content-Type') || 'application/json')
    headers.set('Cache-Control', 'public, s-maxage=20, stale-while-revalidate=60')
    return new Response(upstream.body, { status: upstream.status, headers })
  } catch {
    return Response.json({ error: 'Upstream Yahoo Finance request failed' }, { status: 502 })
  }
}
