// Prevent Cloudflare Pages SPA fallback from returning index.html (text/html) for missing hashed JS/CSS chunks
export const onRequest = () => {
  return new Response('Asset not found', {
    status: 404,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  })
}
