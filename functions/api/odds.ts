// Cloudflare Pages Function: /api/odds?league=mlb|nba
// Secret: set with `npx wrangler pages secret put ODDS_API_KEY --project-name <name>`
export const onRequestGet = async (ctx: { request: Request; env: Record<string, string | undefined> }) => {
  const league = new URL(ctx.request.url).searchParams.get('league')
  const sport = league === 'nba' ? 'basketball_nba' : 'baseball_mlb'
  const apiKey = ctx.env.ODDS_API_KEY || ctx.env.VITE_ODDS_API_KEY

  if (!apiKey) {
    return Response.json({ error: 'ODDS_API_KEY is not configured.' }, { status: 500 })
  }

  const target =
    `https://api.the-odds-api.com/v4/sports/${sport}/odds/` +
    `?regions=us&markets=h2h&oddsFormat=decimal&bookmakers=draftkings,pinnacle,fanduel&apiKey=${apiKey}`

  try {
    const upstream = await fetch(target)
    if (!upstream.ok) {
      const errText = await upstream.text()
      return Response.json({ error: `External API Error: ${errText}` }, { status: upstream.status })
    }
    const data = await upstream.json()
    return Response.json(data, {
      headers: { 'Cache-Control': 'public, s-maxage=600, stale-while-revalidate=3600' }
    })
  } catch {
    return Response.json({ error: 'Internal Server Error while fetching odds.' }, { status: 500 })
  }
}
