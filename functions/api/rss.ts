// Cloudflare Pages Function: /api/rss?u=<feed url>  (RSS -> JSON proxy)
const ALLOWED_HOSTS = [
  'espn.com',
  'yahoo.com',
  'bbci.co.uk',
  'mlb.com',
  'coindesk.com',
  'cointelegraph.com',
  'reuters.com',
  'reutersagency.com',
  'cnbc.com',
  'forexlive.com',
  'investinglive.com'
]
const DEFAULT_URL = 'https://www.espn.com/espn/rss/news'

const isAllowed = (raw: string): boolean => {
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
    // exact host or subdomain match (not substring) to prevent SSRF tricks
    return ALLOWED_HOSTS.some(d => u.hostname === d || u.hostname.endsWith('.' + d))
  } catch {
    return false
  }
}

const stripTags = (s: string) =>
  s
    .replace(/<!\[CDATA\[(.*?)\]\]>/gs, '$1')
    .replace(/<[^>]*>?/gm, '')
    .replace(/&amp;/g, '&')

export const onRequestGet = async (ctx: { request: Request }) => {
  try {
    const requested = new URL(ctx.request.url).searchParams.get('u')
    const rssUrl = requested && isAllowed(requested) ? requested : DEFAULT_URL

    const response = await fetch(rssUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
        Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9'
      }
    })

    if (!response.ok) {
      return Response.json({ status: 'warning', items: [], message: `Fetch failed: ${response.status}` })
    }

    const xml = await response.text()
    const items: any[] = []
    const itemRegex = /<item>([\s\S]*?)<\/item>/g
    let match: RegExpExecArray | null

    while ((match = itemRegex.exec(xml)) !== null) {
      const content = match[1] || ''
      const getTag = (tag: string) => {
        const m = content.match(
          new RegExp(`<(${tag}|dc:${tag})[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/\\1>`, 'i')
        )
        return m && m[2] ? m[2].trim() : ''
      }

      items.push({
        guid: getTag('guid') || getTag('link'),
        link: getTag('link'),
        title: stripTags(getTag('title')),
        description: stripTags(getTag('description')),
        pubDate: getTag('pubDate') || getTag('date')
      })

      if (items.length >= 50) break
    }

    const seen = new Set<string>()
    const uniqueItems = items.filter(item => {
      const key = `${item.title}-${item.link}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })

    return Response.json(
      { status: 'ok', items: uniqueItems },
      { headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=60' } }
    )
  } catch (error: any) {
    return Response.json({ status: 'error', message: error?.message || 'unknown error' }, { status: 500 })
  }
}
