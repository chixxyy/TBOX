// Cloudflare Pages Function: proxy /polymarket/* -> https://gamma-api.polymarket.com/*
export const onRequestGet = async (ctx: { request: Request; params: { path?: string | string[] } }) => {
  const url = new URL(ctx.request.url)
  const segments = Array.isArray(ctx.params.path) ? ctx.params.path : ctx.params.path ? [ctx.params.path] : []
  const target = `https://gamma-api.polymarket.com/${segments.join('/')}${url.search}`

  const upstream = await fetch(target, { headers: { Accept: 'application/json' } })
  const res = new Response(upstream.body, upstream)
  res.headers.set('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=60')
  return res
}
