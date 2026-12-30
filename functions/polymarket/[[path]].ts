// Cloudflare Pages Function: proxy /polymarket/* -> https://gamma-api.polymarket.com/*
export const onRequestGet = async (ctx: { request: Request; params: { path?: string | string[] } }) => {
  const url = new URL(ctx.request.url)
  const segments = Array.isArray(ctx.params.path) ? ctx.params.path : ctx.params.path ? [ctx.params.path] : []
  const target = `https://gamma-api.polymarket.com/${segments.join('/')}${url.search}`

  try {
    const upstream = await fetch(target, { headers: { Accept: 'application/json' } })
    const headers = new Headers()
    headers.set('Content-Type', upstream.headers.get('Content-Type') || 'application/json')
    headers.set('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=60')
    return new Response(upstream.body, { status: upstream.status, headers })
  } catch {
    return Response.json({ error: 'Upstream Polymarket request failed' }, { status: 502 })
  }
}
