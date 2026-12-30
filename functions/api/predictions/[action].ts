import { type Env, getAuthUser } from '../../_shared/auth'

function getTaipeiDateKey(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(d)
}

function matchEspnEvent(events: any[], homeTeam: string, awayTeam: string, commenceTime: string) {
  const predTime = new Date(commenceTime).getTime()
  const homeKey = (homeTeam.split(' ').pop() || '').toLowerCase()
  const awayKey = (awayTeam.split(' ').pop() || '').toLowerCase()

  return (events || []).find((s: any) => {
    const scoreTime = new Date(s.date).getTime()
    const timeDiffHours = Math.abs(predTime - scoreTime) / (1000 * 3600)
    if (timeDiffHours > 12) return false
    const name = String(s.name || '').toLowerCase()
    return name.includes(homeKey) && name.includes(awayKey)
  })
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
  const userId = authUser.id

  if (action === 'place') {
    const matchId = String(body.matchId || '').trim()
    const sportType = body.sportType === 'MLB' || body.sportType === 'NBA' ? body.sportType : null
    const homeTeam = String(body.homeTeam || '').trim()
    const awayTeam = String(body.awayTeam || '').trim()
    const commenceTime = String(body.commenceTime || '').trim()
    const predictedOutcome = body.predictedOutcome === 'home' || body.predictedOutcome === 'away' ? body.predictedOutcome : null

    if (!matchId || !sportType || !homeTeam || !awayTeam || !commenceTime || !predictedOutcome) {
      return Response.json({ error: 'Invalid prediction parameters' }, { status: 400 })
    }

    const commenceMs = Date.parse(commenceTime)
    if (!Number.isFinite(commenceMs) || commenceMs <= Date.now()) {
      return Response.json({ error: '此場賽事已開打或已完賽，無法進行預測！' }, { status: 400 })
    }

    const existing = await env.DB.prepare(
      'SELECT id FROM sports_predictions WHERE user_id = ? AND match_id = ?'
    )
      .bind(userId, matchId)
      .first()
    if (existing) {
      return Response.json({ error: '您已預測過此場賽事！' }, { status: 409 })
    }

    const recent = await env.DB.prepare(
      'SELECT created_at FROM sports_predictions WHERE user_id = ? ORDER BY created_at DESC LIMIT 20'
    )
      .bind(userId)
      .all<{ created_at: string }>()

    const todayKey = getTaipeiDateKey(new Date())
    const todayCount = (recent.results || []).filter(r => getTaipeiDateKey(r.created_at) === todayKey).length
    if (todayCount >= 3) {
      return Response.json({ error: '每日最多預測三場賽事！' }, { status: 400 })
    }

    const id = crypto.randomUUID()
    const createdAt = new Date().toISOString()

    await env.DB.prepare(
      `INSERT INTO sports_predictions
        (id, user_id, match_id, sport_type, home_team, away_team, commence_time, predicted_outcome, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    )
      .bind(id, userId, matchId, sportType, homeTeam, awayTeam, commenceTime, predictedOutcome, createdAt)
      .run()

    return Response.json({
      prediction: {
        id,
        user_id: userId,
        match_id: matchId,
        sport_type: sportType,
        home_team: homeTeam,
        away_team: awayTeam,
        commence_time: commenceTime,
        predicted_outcome: predictedOutcome,
        status: 'pending',
        created_at: createdAt
      }
    })
  }

  if (action === 'resolve') {
    const id = String(body.id || '').trim()
    if (!id) {
      return Response.json({ error: 'Missing prediction id' }, { status: 400 })
    }

    const pred = await env.DB.prepare(
      'SELECT * FROM sports_predictions WHERE id = ? AND user_id = ?'
    )
      .bind(id, userId)
      .first<any>()

    if (!pred) {
      return Response.json({ error: 'Prediction not found' }, { status: 404 })
    }
    if (pred.status !== 'pending') {
      return Response.json({ prediction: pred })
    }

    const league = String(pred.sport_type || '').toLowerCase() === 'mlb' ? 'mlb' : 'nba'
    const sport = league === 'nba' ? 'basketball' : 'baseball'

    const estDateStr = new Date(pred.commence_time).toLocaleDateString('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    })
    const [month, day, year] = estDateStr.split('/')
    const yyyymmdd = `${year}${month}${day}`

    let scoreData: any = null
    try {
      const espnRes = await fetch(
        `https://site.api.espn.com/apis/site/v2/sports/${sport}/${league}/scoreboard?dates=${yyyymmdd}`
      )
      if (espnRes.ok) {
        const espnJson: any = await espnRes.json()
        scoreData = matchEspnEvent(espnJson.events, pred.home_team, pred.away_team, pred.commence_time)
      }
    } catch { /* fallback below */ }

    if (!scoreData) {
      try {
        const espnRes = await fetch(
          `https://site.api.espn.com/apis/site/v2/sports/${sport}/${league}/scoreboard`
        )
        if (espnRes.ok) {
          const espnJson: any = await espnRes.json()
          scoreData = matchEspnEvent(espnJson.events, pred.home_team, pred.away_team, pred.commence_time)
        }
      } catch { /* ignore */ }
    }

    if (!scoreData || scoreData.status?.type?.state !== 'post') {
      return Response.json({ error: 'Game is not finished yet' }, { status: 409 })
    }

    const competitors = scoreData.competitions?.[0]?.competitors || []
    const homeScore = parseInt(competitors.find((c: any) => c.homeAway === 'home')?.score || '0', 10)
    const awayScore = parseInt(competitors.find((c: any) => c.homeAway === 'away')?.score || '0', 10)

    if (homeScore === awayScore) {
      return Response.json({ error: 'Game ended in a draw' }, { status: 409 })
    }

    const winner = homeScore > awayScore ? 'home' : 'away'
    const finalStatus = pred.predicted_outcome === winner ? 'won' : 'lost'

    await env.DB.prepare(
      'UPDATE sports_predictions SET status = ?, home_score = ?, away_score = ? WHERE id = ? AND user_id = ?'
    )
      .bind(finalStatus, homeScore, awayScore, id, userId)
      .run()

    return Response.json({
      prediction: {
        ...pred,
        status: finalStatus,
        home_score: homeScore,
        away_score: awayScore
      }
    })
  }

  if (action === 'delete') {
    const id = String(body.id || '').trim()
    if (!id) {
      return Response.json({ error: 'Missing prediction id' }, { status: 400 })
    }
    const res = await env.DB.prepare('DELETE FROM sports_predictions WHERE id = ? AND user_id = ?')
      .bind(id, userId)
      .run()
    return Response.json({ ok: true, count: res.meta?.changes || 0 })
  }

  return Response.json({ error: 'Unknown prediction action' }, { status: 404 })
}
