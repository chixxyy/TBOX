// Serve existing static assets via ASSETS, but return 404 instead of SPA index.html fallback when missing
export const onRequest = async (ctx: {
  request: Request
  env: { ASSETS?: { fetch: (req: Request) => Promise<Response> } }
}) => {
  if (ctx.env.ASSETS) {
    const assetRes = await ctx.env.ASSETS.fetch(ctx.request)
    const ct = assetRes.headers.get('content-type') || ''
    if (assetRes.status !== 404 && !ct.includes('text/html')) {
      return assetRes
    }
  }
  return new Response('Asset not found', {
    status: 404,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  })
}
