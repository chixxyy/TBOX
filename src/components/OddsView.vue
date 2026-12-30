<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue'
import { api } from '../network'
import { showToast, trackedPlayers, initTrackedPlayers, setScrollProgress, locale, useSportsPredictionsStore, useAuthStore, useSportsStore, goToLogin, type SportsPrediction } from '../stores'

const sportsPredictionsStore = useSportsPredictionsStore()
const authStore = useAuthStore()
const sportsStore = useSportsStore()

interface Outcome { name: string; price: number }
interface Market { key: string; outcomes: Outcome[] }
interface Bookmaker { key: string; title: string; markets: Market[] }
interface Game {
  id: string
  sport_title: string
  commence_time: string
  home_team: string
  away_team: string
  bookmakers: Bookmaker[]
}

const getPlayerFallbackAvatar = (name: string) =>
  `https://ui-avatars.com/api/?name=${encodeURIComponent(name || 'P')}&background=1e293b&color=fff&bold=true`

const onPlayerAvatarError = (e: Event, name: string) => {
  const img = e.target as HTMLImageElement
  const fallback = getPlayerFallbackAvatar(name)
  if (img.src !== fallback) img.src = fallback
}

// ── MLB logo map (ESPN CDN) ──
const espnMlbMap: Record<string, string> = {
  "Arizona Diamondbacks": "ari", "Atlanta Braves": "atl", "Baltimore Orioles": "bal",
  "Boston Red Sox": "bos", "Chicago Cubs": "chc", "Chicago White Sox": "chw",
  "Cincinnati Reds": "cin", "Cleveland Guardians": "cle", "Colorado Rockies": "col",
  "Detroit Tigers": "det", "Houston Astros": "hou", "Kansas City Royals": "kc",
  "Los Angeles Angels": "laa", "Los Angeles Dodgers": "lad", "Miami Marlins": "mia",
  "Milwaukee Brewers": "mil", "Minnesota Twins": "min", "New York Mets": "nym",
  "New York Yankees": "nyy", "Oakland Athletics": "oak", "Athletics": "oak",
  "Philadelphia Phillies": "phi", "Pittsburgh Pirates": "pit", "San Diego Padres": "sd",
  "San Francisco Giants": "sf", "Seattle Mariners": "sea", "St. Louis Cardinals": "stl",
  "Tampa Bay Rays": "tb", "Texas Rangers": "tex", "Toronto Blue Jays": "tor",
  "Washington Nationals": "wsh"
}

// ── NBA logo map (ESPN CDN) ──
const espnNbaMap: Record<string, string> = {
  "Atlanta Hawks": "atl", "Boston Celtics": "bos", "Brooklyn Nets": "bkn",
  "Charlotte Hornets": "cha", "Chicago Bulls": "chi", "Cleveland Cavaliers": "cle",
  "Dallas Mavericks": "dal", "Denver Nuggets": "den", "Detroit Pistons": "det",
  "Golden State Warriors": "gs", "Houston Rockets": "hou", "Indiana Pacers": "ind",
  "LA Clippers": "lac", "Los Angeles Clippers": "lac", "Los Angeles Lakers": "lal",
  "Memphis Grizzlies": "mem", "Miami Heat": "mia", "Milwaukee Bucks": "mil",
  "Minnesota Timberwolves": "min", "New Orleans Pelicans": "no", "New York Knicks": "ny",
  "Oklahoma City Thunder": "okc", "Orlando Magic": "orl", "Philadelphia 76ers": "phi",
  "Phoenix Suns": "phx", "Portland Trail Blazers": "por", "Sacramento Kings": "sac",
  "San Antonio Spurs": "sa", "Toronto Raptors": "tor", "Utah Jazz": "utah",
  "Washington Wizards": "wsh"
}

const getMlbLogo = (name: string) => {
  const abbr = espnMlbMap[name]
  return abbr
    ? `https://a.espncdn.com/i/teamlogos/mlb/500/scoreboard/${abbr}.png`
    : `https://ui-avatars.com/api/?name=${encodeURIComponent(name.split(' ').slice(-2).join(' '))}&background=1e293b&color=fff&bold=true`
}

const getNbaLogo = (name: string) => {
  const abbr = espnNbaMap[name]
  return abbr
    ? `https://a.espncdn.com/i/teamlogos/nba/500/scoreboard/${abbr}.png`
    : `https://ui-avatars.com/api/?name=${encodeURIComponent(name.split(' ').slice(-2).join(' '))}&background=1e293b&color=fff&bold=true`
}

const formatTime = (iso: string) => {
  const d = new Date(iso)
  const now = new Date()
  const diff = (d.getTime() - now.getTime()) / 3600000
  if (diff < 0 && diff > -4) return locale.value === 'zh-TW' ? '進行中 🔴' : 'LIVE 🔴'
  if (diff <= -4) return locale.value === 'zh-TW' ? '已結束' : 'Ended'
  
  const datePart = `${d.getMonth() + 1}/${d.getDate()}`
  const timePart = `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`
  
  return locale.value === 'zh-TW' ? `${datePart} ${timePart} 開打` : `${datePart} ${timePart} Start`
}

const getOdds = (game: Game, team: string) => {
  const prices: number[] = []
  game.bookmakers.forEach(bm => {
    const h2h = bm.markets.find(m => m.key === 'h2h')
    if (h2h) {
      const o = h2h.outcomes.find(o => o.name === team)
      if (o) prices.push(o.price)
    }
  })
  if (!prices.length) return '-'
  return (prices.reduce((a, b) => a + b, 0) / prices.length).toFixed(2)
}

const getOddsStyle = (odds: string) => {
  if (odds === '-') return { bg: 'bg-slate-800', text: 'text-slate-500 border-slate-700' }
  const prob = (1 / parseFloat(odds)) * 100
  if (prob >= 60) return { bg: 'bg-green-500/20', text: 'text-green-400 border-green-500/50' }
  if (prob >= 40) return { bg: 'bg-blue-500/20', text: 'text-blue-400 border-blue-500/50' }
  return { bg: 'bg-red-500/20', text: 'text-red-400 border-red-500/50' }
}

const openBookmaker = (sport: 'MLB' | 'NBA') => {
  const urls = {
    'MLB': 'https://www.pinnacle.com/zh-tw/baseball/mlb/matchups/',
    'NBA': 'https://www.pinnacle.com/zh-tw/basketball/nba/matchups/'
  }
  window.open(urls[sport], '_blank')
}

// Normalized implied win probability (removes bookmaker vig)
const getWinProb = (game: Game, awayTeam: string, homeTeam: string): { away: number, home: number } => {
  const awayOddsStr = getOdds(game, awayTeam)
  const homeOddsStr = getOdds(game, homeTeam)
  if (awayOddsStr === '-' || homeOddsStr === '-') return { away: 50, home: 50 }

  const awayImplied = 1 / parseFloat(awayOddsStr)
  const homeImplied = 1 / parseFloat(homeOddsStr)
  const total = awayImplied + homeImplied

  return {
    away: Math.round((awayImplied / total) * 100),
    home: Math.round((homeImplied / total) * 100)
  }
}

// ── Data / Loading ──
const mlbGames = computed({
  get: () => sportsStore.mlbGames,
  set: (val) => { sportsStore.mlbGames = val }
})
const nbaGames = computed({
  get: () => sportsStore.nbaGames,
  set: (val) => { sportsStore.nbaGames = val }
})
const mlbLoading = ref(false)
const nbaLoading = ref(false)
const mlbError = ref('')
const nbaError = ref('')
const isQuotaExceeded = computed({
  get: () => sportsStore.isQuotaExceeded,
  set: (val) => { sportsStore.isQuotaExceeded = val }
})
const activeLeague = ref<'MLB' | 'NBA' | '球員' | '預測'>('MLB')
const lastUpdateStr = ref('')

// ── Score Data ──
const mlbScores = computed({
  get: () => sportsStore.mlbScores,
  set: (val) => { sportsStore.mlbScores = val }
})
const nbaScores = computed({
  get: () => sportsStore.nbaScores,
  set: (val) => { sportsStore.nbaScores = val }
})
const mlbStandings = computed({
  get: () => sportsStore.mlbStandings,
  set: (val) => { sportsStore.mlbStandings = val }
})
const nbaStandings = computed({
  get: () => sportsStore.nbaStandings,
  set: (val) => { sportsStore.nbaStandings = val }
})

// ── Player Sub-filter ──
const currentYear = new Date().getFullYear()
const playerTypeFilter = ref<'all' | 'hitting' | 'pitching'>('all')
const teamFilter = ref('ALL')
const isTeamMenuOpen = ref(false)
const teamSearchQuery = ref('')

const filteredAvailableTeams = computed(() => {
  const query = teamSearchQuery.value.toUpperCase()
  if (!query) return availableTeams.value
  return availableTeams.value.filter(t => t.includes(query))
})

// Close menu when clicking outside
onMounted(() => {
  window.addEventListener('click', (e) => {
    const target = e.target as HTMLElement
    if (!target.closest('.team-dropdown-container')) {
      isTeamMenuOpen.value = false
    }
  })
})

let rafId: number | null = null
const handleScroll = (e: Event) => {
  if (rafId) cancelAnimationFrame(rafId)
  rafId = requestAnimationFrame(() => {
    const el = e.target as HTMLElement
    const scrollMax = el.scrollHeight - el.clientHeight
    if (scrollMax <= 0) {
      setScrollProgress(0)
    } else {
      const progress = (el.scrollTop / scrollMax) * 100
      setScrollProgress(progress)
    }
  })
}

onUnmounted(() => {
  if (rafId) cancelAnimationFrame(rafId)
})

const filteredTrackedPlayers = computed(() => {
  if (playerTypeFilter.value === 'all') return trackedPlayers.value
  return trackedPlayers.value.filter(p => p.roles.includes(playerTypeFilter.value as 'hitting' | 'pitching'))
})

// Group players by team
const groupedPlayers = computed(() => {
  const groups: Record<string, any[]> = {}
  filteredTrackedPlayers.value.forEach(player => {
    const team = player.team || 'Unknown'
    if (teamFilter.value !== 'ALL' && team !== teamFilter.value) return
    
    if (!groups[team]) {
      groups[team] = []
    }
    const list = groups[team]
    if (list) list.push(player)
  })
  // Sort teams alphabetically
  const sortedTeams = Object.keys(groups).sort()
  const acc: Record<string, any[]> = {}
  sortedTeams.forEach(team => {
    acc[team] = groups[team] || []
  })
  return acc
})

// Unique teams for filter
const availableTeams = computed(() => {
  const teams = new Set<string>()
  trackedPlayers.value.forEach(p => {
    if (p.team) teams.add(p.team)
  })
  return ['ALL', ...Array.from(teams).sort()]
})

const lastRefreshTime = ref(0)
const fetchPlayerStats = async (isManual = false) => {
  if (isManual) {
    const now = Date.now()
    const cooldown = 10 * 60 * 1000 // 10 mins
    if (now - lastRefreshTime.value < cooldown) {
      showToast('已是最新資料', '為避免系統負載過重，請稍後再試。')
      return
    }
    lastRefreshTime.value = now
  }

  // 1. Process players in chunks to speed up loading while staying safe
  const chunkSize = 10
  const players = trackedPlayers.value
  
  for (let i = 0; i < players.length; i += chunkSize) {
    const chunk = players.slice(i, i + chunkSize)
    
    // Process this chunk in parallel
    await Promise.all(chunk.map(async (p) => {
      p.loading = true
      p.error = ''
      try {
        // 1. Try to fetch Current Season Stats dynamically
        const resLive = await fetch(`https://statsapi.mlb.com/api/v1/people/${p.id}/stats?stats=season&season=${currentYear}&group=hitting,pitching`)
        const dataLive = await resLive.json()
        
        let foundCurrent = false
        if (dataLive.stats && dataLive.stats.length > 0) {
          const hitting = dataLive.stats.find((s:any) => s.group.displayName === 'hitting')?.splits?.[0]
          const pitching = dataLive.stats.find((s:any) => s.group.displayName === 'pitching')?.splits?.[0]
          
          if (hitting || pitching) {
            if (hitting) p.hitting = { ...hitting.stat, year: String(currentYear) }
            if (pitching) p.pitching = { ...pitching.stat, year: String(currentYear) }
            foundCurrent = true
          }
        }

        // 2. Fallback to YearByYear if current season data is completely missing
        if (!foundCurrent) {
          const resHistory = await fetch(`https://statsapi.mlb.com/api/v1/people/${p.id}/stats?stats=yearByYear&group=hitting,pitching`)
          const dataHistory = await resHistory.json()
          if (dataHistory.stats) {
            const hittingGroup = dataHistory.stats.find((s:any) => s.group.displayName === 'hitting')
            const pitchingGroup = dataHistory.stats.find((s:any) => s.group.displayName === 'pitching')
            if (hittingGroup?.splits?.length) {
              const last = hittingGroup.splits[hittingGroup.splits.length - 1]
              p.hitting = { ...last.stat, year: last.year }
            }
            if (pitchingGroup?.splits?.length) {
              const last = pitchingGroup.splits[pitchingGroup.splits.length - 1]
              p.pitching = { ...last.stat, year: last.year }
            }
          }
        }
        
        // Auto-select based on what data is available if not strictly dual
        if (!p.hitting && p.pitching) p.activeStatType = 'pitching'
        if (p.hitting && !p.pitching) p.activeStatType = 'hitting'
      } catch (err) {
        p.error = '無法取得即時成績'
      } finally {
        p.loading = false
      }
    }))
    
    // Trigger reactivity for normalized state
    sportsStore.playersById = { ...sportsStore.playersById }
    
    // Add a small delay between chunks to prevent API rate limiting
    if (i + chunkSize < players.length) {
      await new Promise(r => setTimeout(r, 100))
    }
  }

  // Save fully hydrated players to cache
  localStorage.setItem('mlb_players_with_stats_v3', JSON.stringify({
    timestamp: Date.now(),
    byId: sportsStore.playersById,
    ids: sportsStore.playerIds
  }))
}

type SortMode = 'time' | 'prob_desc' | 'alpha'
const sortMode = ref<SortMode>('time')

const sortModes: { key: SortMode; label: string; icon: string }[] = [
  { key: 'time',      label: '開賽',    icon: '🕐' },
  { key: 'prob_desc', label: '勝率',  icon: '📉' },
  { key: 'alpha',     label: '字母',   icon: '🔤' },
]

const currentSort = computed(() => {
  const item = sortModes.find(s => s.key === sortMode.value)!
  let label = item.label
  if (locale.value !== 'zh-TW') {
    if (item.key === 'time') label = 'Time'
    else if (item.key === 'prob_desc') label = 'Prob'
    else if (item.key === 'alpha') label = 'Alpha'
  }
  return { ...item, label }
})

const cycleSort = () => {
  const idx = sortModes.findIndex(s => s.key === sortMode.value)
  sortMode.value = sortModes[(idx + 1) % sortModes.length]!.key
}

// Get the max win probability from a game (used for sorting)
const getMaxProb = (game: Game) => {
  const awayOdds = getOdds(game, game.away_team)
  const homeOdds = getOdds(game, game.home_team)
  if (awayOdds === '-' || homeOdds === '-') return 50
  const a = 1 / parseFloat(awayOdds)
  const h = 1 / parseFloat(homeOdds)
  return Math.round((Math.max(a, h) / (a + h)) * 100)
}

const applySort = (games: Game[]) => {
  const copy = [...games]
  switch (sortMode.value) {
    case 'prob_desc': return copy.sort((a, b) => getMaxProb(b) - getMaxProb(a))
    case 'alpha':     return copy.sort((a, b) => a.away_team.localeCompare(b.away_team))
    default:          return copy.sort((a, b) => new Date(a.commence_time).getTime() - new Date(b.commence_time).getTime())
  }
}

const sortedMlbGames = computed(() => applySort(mlbGames.value))
const sortedNbaGames = computed(() => applySort(nbaGames.value))

// ── Score Matching Logic ──
const findScore = (game: Game, league: 'MLB' | 'NBA') => {
  const scores = league === 'MLB' ? mlbScores.value : nbaScores.value
  return scores.find(s => {
    // Match based on home/away team name overlap AND within a 12-hour window
    // This prevents matching yesterday's "Final" game to tomorrow's scheduled game
    const gameTime = new Date(game.commence_time).getTime()
    const scoreTime = new Date(s.date).getTime()
    const timeDiffHours = Math.abs(gameTime - scoreTime) / (1000 * 3600)
    
    // Safety check: only match games within 12 hours
    if (timeDiffHours > 12) return false

    const homeWords = game.home_team.split(' ')
    const awayWords = game.away_team.split(' ')
    const homeKey = (homeWords[homeWords.length - 1] || '').toLowerCase()
    const awayKey = (awayWords[awayWords.length - 1] || '').toLowerCase()
    return s.name.toLowerCase().includes(homeKey) && s.name.toLowerCase().includes(awayKey)
  })
}

const getLiveStatus = (game: Game, league: 'MLB' | 'NBA') => {
  const scoreData = findScore(game, league)
  if (!scoreData || scoreData.status.type.state === 'pre') {
    return { isLive: false, label: formatTime(game.commence_time) }
  }
  
  const status = scoreData.status
  let detail = status.type.shortDetail
  
  if (league === 'MLB') {
    // Advanced MLB translation logic
    const isInning = detail.toLowerCase().includes('inning') || /\d/.test(detail)
    if (locale.value === 'zh-TW') {
      detail = detail.replace(/Top/i, '↑').replace(/Bot/i, '↓').replace(/Mid/i, '中').replace(/End/i, '末')
      detail = detail.replace(/1st/i, '1').replace(/2nd/i, '2').replace(/3rd/i, '3').replace(/(\d+)th/i, '$1')
      detail = detail.replace(/Inning/i, '')
      if (isInning && !detail.includes('局') && !detail.includes('末') && !detail.includes('中')) {
        detail = detail.trim() + ' 局'
      }
    } else {
      detail = detail.replace(/↑/g, 'Top ').replace(/↓/g, 'Bot ')
    }
  } else {
    if (locale.value === 'zh-TW') {
      detail = detail.replace('1st', '1節').replace('2nd', '2節').replace('3rd', '3節').replace('4th', '4節')
      detail = detail.replace('Quarter', '節').replace('Half', '半場')
    }
  }

  return { 
    isLive: status.type.state === 'in', 
    label: detail,
    isFinal: status.type.state === 'post',
    scores: {
      home: scoreData.competitions[0].competitors.find((c:any) => c.homeAway === 'home')?.score || '0',
      away: scoreData.competitions[0].competitors.find((c:any) => c.homeAway === 'away')?.score || '0'
    },
    situation: scoreData.competitions[0].situation || null,
    competitors: scoreData.competitions[0].competitors // expose raw competitors for ID matching
  }
}

const fetchOddsOnly = async () => {
  if (isQuotaExceeded.value) return;

  // Cache odds for 15 minutes to save key usage (independent of off-season empty leagues)
  const oddsAge = Date.now() - sportsStore.lastOddsFetchTime
  if (sportsStore.lastOddsFetchTime > 0 && oddsAge < 15 * 60 * 1000) {
    console.log('%c[Sports Sync] 💤 Odds Cache Valid, Skipping Fetch', "color: #10b981; font-style: italic;");
    return;
  }

  // Note: Do NOT gate Odds API on ESPN scoreboard `pre`/`in` state.
  // ESPN's default scoreboard still shows yesterday's `post` games until ~noon ET,
  // while The Odds API already lists today's/tomorrow's upcoming matchups.
  const isMlbOffSeason = getSeasonProgress('MLB').status === '休賽季' && mlbScores.value.length === 0
  const needsMlb = !isMlbOffSeason
  const needsNba = true

  mlbLoading.value = needsMlb
  nbaLoading.value = needsNba
  mlbError.value = ''
  nbaError.value = ''
  
  try {
    const [mlb, nba] = await Promise.allSettled([
      needsMlb ? api.getMLBOdds() : Promise.resolve(mlbGames.value), 
      needsNba ? api.getNBAOdds() : Promise.resolve(nbaGames.value)
    ])

    if (mlb.status === 'fulfilled') {
      mlbGames.value = Array.isArray(mlb.value) ? mlb.value : []
    } else {
      const err = mlb.reason as any;
      if (err.code === 'OUT_OF_USAGE_CREDITS') {
        isQuotaExceeded.value = true;
        mlbError.value = 'API 配額已達上限'
        if (oddsTimer) clearInterval(oddsTimer);
      } else {
        mlbError.value = err.message || '無法取得賠率'
      }
    }

    if (nba.status === 'fulfilled') {
      nbaGames.value = Array.isArray(nba.value) ? nba.value : []
    } else {
      const err = nba.reason as any;
      if (err.code === 'OUT_OF_USAGE_CREDITS') {
        isQuotaExceeded.value = true;
        nbaError.value = 'API 配額已達上限'
        if (oddsTimer) clearInterval(oddsTimer);
      } else {
        nbaError.value = err.message || '無法取得賠率'
      }
    }
    if (mlb.status === 'fulfilled' || nba.status === 'fulfilled') {
      sportsStore.lastOddsFetchTime = Date.now()
    }
  } catch (err) {
    console.error('[Odds Engine] Sync Error:', err)
  } finally {
    mlbLoading.value = false
    nbaLoading.value = false
  }
}

const isRapidMode = computed(() => {
  const mlbLive = mlbScores.value.some(s => s.status.type.state === 'in')
  const nbaLive = nbaScores.value.some(s => s.status.type.state === 'in')
  return mlbLive || nbaLive
})

const fetchScoresOnly = async () => {
  const scoresAge = Date.now() - sportsStore.lastScoresFetchTime
  const interval = isRapidMode.value ? 15000 : 60000
  if (mlbScores.value.length > 0 && nbaScores.value.length > 0 && scoresAge < interval) {
    scheduleNextScoreFetch()
    return
  }

  try {
    const [mlbS, nbaS] = await Promise.allSettled([
      api.getEspnScores('mlb'),
      api.getEspnScores('nba')
    ])
    if (mlbS.status === 'fulfilled') mlbScores.value = mlbS.value.events || []
    if (nbaS.status === 'fulfilled') nbaScores.value = nbaS.value.events || []
    if (mlbS.status === 'fulfilled' || nbaS.status === 'fulfilled') {
      sportsStore.lastScoresFetchTime = Date.now()
    }
    checkAndResolvePredictions()
    
    // Update timestamp on every score sync
    const now = new Date()
    lastUpdateStr.value = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}:${now.getSeconds().toString().padStart(2, '0')}`

    // Diagnostic console log for verification
    const liveMlb = mlbScores.value.filter(s => s.status.type.state === 'in').length
    const liveNba = nbaScores.value.filter(s => s.status.type.state === 'in').length
    console.log(`%c[Sports Sync] ${isRapidMode.value ? '⚡ Rapid (15s)' : '🍃 Eco (60s)'} | MLB Live: ${liveMlb} | NBA Live: ${liveNba} | Time: ${lastUpdateStr.value}`, "color: #fbbf24; font-weight: bold;");
    if (isRapidMode.value) {
      const mlbInfo = mlbScores.value.filter(s => s.status.type.state === 'in').map(s => `${s.name}: ${s.competitions[0].competitors[0].score}-${s.competitions[0].competitors[1].score}`)
      const nbaInfo = nbaScores.value.filter(s => s.status.type.state === 'in').map(s => `${s.name}: ${s.competitions[0].competitors[0].score}-${s.competitions[0].competitors[1].score}`)
      if (mlbInfo.length) console.log("⚾ MLB LIVE:", mlbInfo.join(" | "))
      if (nbaInfo.length) console.log("🏀 NBA LIVE:", nbaInfo.join(" | "))
    }
  } catch (e) {
    console.error('Failed to update scores', e)
  } finally {
    // Hidden logic: 15s if live games exist, else 1min
    scheduleNextScoreFetch()
  }
}

const handlePredict = async (game: Game, league: 'MLB' | 'NBA', predictedTeam: 'home' | 'away') => {
  if (!authStore.chatSession?.user?.id) {
    showToast('請先登入', '預測功能僅限會員使用，請先登入帳號。', false)
    goToLogin()
    return
  }

  if (new Date(game.commence_time).getTime() < Date.now()) {
    showToast('預測失敗', '此場賽事已開打或已完賽，無法進行預測！', false)
    return
  }

  await sportsPredictionsStore.placePrediction(
    authStore.chatSession.user.id,
    game.id,
    league,
    game.home_team,
    game.away_team,
    game.commence_time,
    predictedTeam
  )
}

const getPredictedOutcome = (matchId: string) => {
  return sportsPredictionsStore.predictions.find(p => p.match_id === matchId)
}

const getPredictionScore = (pred: SportsPrediction) => {
  if (pred.home_score !== undefined && pred.home_score !== null && pred.away_score !== undefined && pred.away_score !== null) {
    return { home: pred.home_score, away: pred.away_score }
  }

  const league = pred.sport_type
  const scores = league === 'MLB' ? mlbScores.value : nbaScores.value
  const scoreData = scores.find(s => {
    const predTime = new Date(pred.commence_time).getTime()
    const scoreTime = new Date(s.date).getTime()
    const timeDiffHours = Math.abs(predTime - scoreTime) / (1000 * 3600)
    if (timeDiffHours > 12) return false

    const homeWords = pred.home_team.split(' ')
    const awayWords = pred.away_team.split(' ')
    const homeKey = (homeWords[homeWords.length - 1] || '').toLowerCase()
    const awayKey = (awayWords[awayWords.length - 1] || '').toLowerCase()
    return s.name.toLowerCase().includes(homeKey) && s.name.toLowerCase().includes(awayKey)
  })

  if (scoreData && (scoreData.status.type.state === 'in' || scoreData.status.type.state === 'post')) {
    const competitors = scoreData.competitions[0].competitors
    return {
      home: competitors.find((c: any) => c.homeAway === 'home')?.score || '0',
      away: competitors.find((c: any) => c.awayAway === 'away' || c.homeAway === 'away')?.score || '0'
    }
  }
  return null
}

const checkAndResolvePredictions = async () => {
  if (!authStore.chatSession?.user?.id) return

  const fetchedPastScores = new Map<string, any>()

  for (const pred of sportsPredictionsStore.predictions) {
    if (pred.status !== 'pending') continue

    const league = pred.sport_type
    const scores = league === 'MLB' ? mlbScores.value : nbaScores.value

    let scoreData = scores.find(s => {
      const predTime = new Date(pred.commence_time).getTime()
      const scoreTime = new Date(s.date).getTime()
      const timeDiffHours = Math.abs(predTime - scoreTime) / (1000 * 3600)
      
      // Safety check: only match games within 12 hours
      if (timeDiffHours > 12) return false

      const homeWords = pred.home_team.split(' ')
      const awayWords = pred.away_team.split(' ')
      const homeKey = (homeWords[homeWords.length - 1] || '').toLowerCase()
      const awayKey = (awayWords[awayWords.length - 1] || '').toLowerCase()
      return s.name.toLowerCase().includes(homeKey) && s.name.toLowerCase().includes(awayKey)
    })

    // If not found in today's scores but game start time has passed by > 4 hours, fetch historical scoreboard
    if (!scoreData && new Date(pred.commence_time).getTime() < Date.now() - 4 * 3600 * 1000) {
      try {
        const d = new Date(pred.commence_time)
        const estDateStr = d.toLocaleDateString('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
        const [month, day, year] = estDateStr.split('/')
        const yyyymmdd = `${year}${month}${day}`
        const cacheKey = `${league}_${yyyymmdd}`
        
        let pastEvents = []
        if (fetchedPastScores.has(cacheKey)) {
          pastEvents = fetchedPastScores.get(cacheKey)
        } else {
          const res = await api.getEspnScores(league.toLowerCase() as 'mlb' | 'nba', yyyymmdd)
          pastEvents = res?.events || []
          fetchedPastScores.set(cacheKey, pastEvents)
        }
        
        scoreData = pastEvents.find((s: any) => {
          const homeWords = pred.home_team.split(' ')
          const awayWords = pred.away_team.split(' ')
          const homeKey = (homeWords[homeWords.length - 1] || '').toLowerCase()
          const awayKey = (awayWords[awayWords.length - 1] || '').toLowerCase()
          return s.name.toLowerCase().includes(homeKey) && s.name.toLowerCase().includes(awayKey)
        })
      } catch (err) {
        console.error('Failed to fetch past scores for prediction resolution:', err)
      }
    }

    if (scoreData && scoreData.status.type.state === 'post') {
      const competitors = scoreData.competitions[0].competitors
      const homeScoreObj = competitors.find((c: any) => c.homeAway === 'home')
      const awayScoreObj = competitors.find((c: any) => c.awayAway === 'away' || c.homeAway === 'away')

      const homeScore = parseInt(homeScoreObj?.score || '0')
      const awayScore = parseInt(awayScoreObj?.score || '0')

      let winner: 'home' | 'away' | 'draw' = 'draw'
      if (homeScore > awayScore) winner = 'home'
      else if (awayScore > homeScore) winner = 'away'

      if (winner !== 'draw') {
        const isCorrect = pred.predicted_outcome === winner
        const finalStatus = isCorrect ? 'won' : 'lost'
        await sportsPredictionsStore.updatePredictionStatus(pred.id, finalStatus, homeScore, awayScore)
        showToast(
          isCorrect ? '預測成功 🎉' : '預測失敗 😢',
          `${pred.home_team} vs ${pred.away_team} 完賽比數為 ${homeScore}:${awayScore}，您預測 ${pred.predicted_outcome === 'home' ? pred.home_team : pred.away_team}。`
        )
      }
    }
  }
}

const predictionToDelete = ref<SportsPrediction | null>(null)

const triggerDeletePrediction = (pred: SportsPrediction) => {
  predictionToDelete.value = pred
}

const confirmDeletePrediction = async () => {
  if (predictionToDelete.value) {
    await sportsPredictionsStore.deletePrediction(predictionToDelete.value.id)
    predictionToDelete.value = null
  }
}

const scheduleNextScoreFetch = () => {
  if (scoreTimer) clearTimeout(scoreTimer)
  const interval = isRapidMode.value ? 15000 : 60000
  scoreTimer = setTimeout(() => {
    if (!document.hidden) fetchScoresOnly()
    else scheduleNextScoreFetch()
  }, interval)
}

const fetchAll = async () => {
  await Promise.all([
    fetchScoresOnly(),
    fetchStandings()
  ])
  await fetchOddsOnly()
}

const fetchStandings = async () => {
  const standingsAge = Date.now() - sportsStore.lastStandingsFetchTime
  if (mlbStandings.value.length > 0 && nbaStandings.value.length > 0 && standingsAge < 60 * 60 * 1000) {
    return
  }

  try {
    const [mlbRes, nbaRes] = await Promise.all([
      api.getEspnStandings('mlb'),
      api.getEspnStandings('nba')
    ])
    
    // Helper to sort entries by win percentage
    const processStandings = (children: any[]) => {
      return (children || []).map(child => {
        if (child.standings && child.standings.entries) {
          child.standings.entries.sort((a: any, b: any) => {
            const aPct = a.stats.find((s: any) => s.name === 'winPercent')?.value || 0
            const bPct = b.stats.find((s: any) => s.name === 'winPercent')?.value || 0
            return bPct - aPct
          })
        }
        return child
      })
    }

    mlbStandings.value = processStandings(mlbRes?.children)
    nbaStandings.value = processStandings(nbaRes?.children)
    sportsStore.lastStandingsFetchTime = Date.now()
  } catch (err) {
    console.error('Failed to fetch standings', err)
  }
}

// Predict season progress dynamically based on actual standings games played or calendar fallback
const getSeasonProgress = (league: 'MLB' | 'NBA') => {
  const now = new Date()
  const year = now.getFullYear()
  const month = now.getMonth() // 0-indexed (0 = Jan, 9 = Oct, 10 = Nov)
  
  if (league === 'NBA') {
    // 1. If we have live ESPN standings, calculate actual max games played (wins + losses)
    if (nbaStandings.value && nbaStandings.value.length > 0) {
      let maxPlayed = 0
      for (const conf of nbaStandings.value) {
        for (const entry of conf?.standings?.entries || []) {
          const w = Number(entry.stats?.find((s: any) => s.name === 'wins')?.value || 0)
          const l = Number(entry.stats?.find((s: any) => s.name === 'losses')?.value || 0)
          if (w + l > maxPlayed) maxPlayed = w + l
        }
      }
      if (maxPlayed > 0) {
        let status = '例行賽'
        if (maxPlayed >= 82) {
          status = (month >= 3 && month <= 5) ? '季後賽' : '休賽季'
        } else if (maxPlayed >= 75) {
          status = '例行賽末段'
        }
        return { played: Math.min(maxPlayed, 82), total: 82, status }
      }
    }

    // 2. Calendar fallback: NBA season spans Oct (month 9) -> Apr (month 3) of next year
    const isNewSeasonFall = month >= 9 // Oct, Nov, Dec belong to the new season starting in current year
    const startYear = isNewSeasonFall ? year : year - 1
    const endYear = isNewSeasonFall ? year + 1 : year

    const start = new Date(startYear, 9, 21).getTime()
    const end = new Date(endYear, 3, 13).getTime()
    const playoffEnd = new Date(endYear, 5, 22).getTime() // Playoffs end around late June
    
    if (now.getTime() > playoffEnd) return { played: 82, total: 82, status: '休賽季' }
    if (now.getTime() > end) return { played: 82, total: 82, status: '季後賽' }
    if (now.getTime() < start) return { played: 0, total: 82, status: '休賽季' }
    
    const totalDays = (end - start) / (1000 * 3600 * 24)
    const currentDays = (now.getTime() - start) / (1000 * 3600 * 24)
    const played = Math.max(1, Math.round((currentDays / totalDays) * 82))
    let status = '例行賽'
    if (played >= 75) status = '例行賽末段'
    return { played: Math.min(played, 82), total: 82, status }
  } else {
    // 1. Live MLB standings games played check
    if (mlbStandings.value && mlbStandings.value.length > 0 && month >= 2 && month <= 10) {
      let maxPlayed = 0
      for (const lg of mlbStandings.value) {
        for (const entry of lg?.standings?.entries || []) {
          const w = Number(entry.stats?.find((s: any) => s.name === 'wins')?.value || 0)
          const l = Number(entry.stats?.find((s: any) => s.name === 'losses')?.value || 0)
          if (w + l > maxPlayed) maxPlayed = w + l
        }
      }
      if (maxPlayed > 0 && maxPlayed < 162) {
        const status = maxPlayed >= 150 ? '例行賽末段' : '例行賽'
        return { played: maxPlayed, total: 162, status }
      }
    }

    // 2. Dynamic MLB Logic: Current Year March to Sep
    const start = new Date(year, 2, 26).getTime()
    const end = new Date(year, 8, 28).getTime()
    const playoffEnd = new Date(year, 10, 5).getTime() // Playoffs end around early November
    
    if (now.getTime() > playoffEnd) return { played: 162, total: 162, status: '休賽季' }
    if (now.getTime() > end) return { played: 162, total: 162, status: '季後賽' }
    if (now.getTime() < start) return { played: 0, total: 162, status: '休賽季' }
    
    const totalDays = (end - start) / (1000 * 3600 * 24)
    const currentDays = (now.getTime() - start) / (1000 * 3600 * 24)
    const played = Math.round((currentDays / totalDays) * 162)
    let status = '例行賽'
    if (played >= 155) status = '例行賽末段'
    return { played: Math.max(1, Math.min(played, 162)), total: 162, status }
  }
}

let oddsTimer: ReturnType<typeof setInterval> | null = null
let scoreTimer: ReturnType<typeof setTimeout> | null = null

onMounted(async () => {
  fetchAll()
  if (authStore.chatSession?.user?.id) {
    sportsPredictionsStore.fetchPredictions(authStore.chatSession.user.id)
  }
  const loadedFromCache = await initTrackedPlayers()
  if (!loadedFromCache) {
    fetchPlayerStats()
  }
  
  // Odds Timer: 30 Minutes (to save API quota)
  oddsTimer = setInterval(() => {
    if (!document.hidden) fetchOddsOnly()
  }, 1_800_000)

  // Start the adaptive hidden logic
  // (The loop is self-sustaining via setTimeout in fetchScoresOnly)
})

onUnmounted(() => {
  if (oddsTimer) clearInterval(oddsTimer)
  if (scoreTimer) clearTimeout(scoreTimer)
})
</script>

<template>
  <div class="flex flex-col h-full w-full bg-[#05080f] text-slate-300">

    <!-- Stats Header (Adaptive) -->
    <div class="h-16 md:h-20 border-b border-slate-800 flex items-center px-1.5 md:px-6 space-x-1 md:space-x-3 shrink-0 bg-[#0a0f1c] w-full overflow-hidden">
      
      <!-- Box 1: Overall Title -->
      <div class="flex-1 flex items-center space-x-1 md:space-x-4 bg-[#111827] border border-slate-800 rounded-lg px-1.5 md:px-4 py-1.5 md:py-2.5 min-w-0">
        <div class="w-6 h-6 md:w-9 md:h-9 rounded-full bg-blue-900/30 border border-blue-800/50 flex items-center justify-center text-blue-400 shrink-0">
          <svg xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5 md:h-4 md:w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" /></svg>
        </div>
        <div class="min-w-0">
          <div class="text-[8px] md:text-[10px] text-slate-500 font-mono tracking-widest uppercase truncate">{{ locale === 'zh-TW' ? '即時更新' : 'Live Update' }}</div>
          <div class="text-white font-bold text-xs md:text-lg leading-none">{{ locale === 'zh-TW' ? '運彩賠率' : 'Sports Odds' }}</div>
        </div>
      </div>

      <!-- Box 2: MLB Stats -->
      <div class="flex-1 flex items-center space-x-1 md:space-x-4 bg-[#111827] border border-slate-800 rounded-lg px-1.5 md:px-4 py-1.5 md:py-2.5 min-w-0" :title="locale === 'zh-TW' ? 'MLB 賽季進度' : 'MLB Season Progress'">
        <div class="w-6 h-6 md:w-9 md:h-9 rounded-full bg-blue-900/30 border border-blue-800/50 flex items-center justify-center shrink-0">
          <span class="text-[12px] md:text-[16px] leading-none text-blue-400 opacity-80 backdrop-grayscale">⚾</span>
        </div>
        <div class="min-w-0 relative flex-1">
          <div class="text-[8px] md:text-[10px] text-slate-500 font-mono tracking-widest uppercase truncate">{{ locale === 'zh-TW' ? 'MLB 賽季' : 'MLB Season' }}</div>
          <div class="text-white font-bold text-xs md:text-lg leading-none">{{ getSeasonProgress('MLB').played }} <span class="text-[8px] md:text-[10px] text-slate-500">/ 162</span></div>
          <span v-if="getSeasonProgress('MLB').status === '季後賽'" class="absolute -top-1 -right-0.5 md:-top-5 md:right-0 text-[6px] md:text-[8px] bg-blue-500/20 text-blue-500 px-1 py-0.5 rounded border border-blue-500/30 font-black animate-pulse whitespace-nowrap uppercase">Postseason</span>
        </div>
      </div>

      <!-- Box 3: NBA Stats -->
      <div class="flex-1 flex items-center space-x-1 md:space-x-4 bg-[#111827] border border-slate-800 rounded-lg px-1.5 md:px-4 py-1.5 md:py-2.5 min-w-0 relative" :title="locale === 'zh-TW' ? 'NBA 賽季進度' : 'NBA Season Progress'">
        <div class="w-6 h-6 md:w-9 md:h-9 rounded-full bg-orange-900/30 border border-orange-800/50 flex items-center justify-center shrink-0">
          <span class="text-[12px] md:text-[16px] leading-none text-orange-400 opacity-80">🏀</span>
        </div>
        <div class="min-w-0 relative flex-1">
          <div class="text-[8px] md:text-[10px] text-slate-500 font-mono tracking-widest uppercase truncate mb-0.5">{{ locale === 'zh-TW' ? 'NBA 賽季' : 'NBA Season' }}</div>
          <div class="text-white font-bold text-xs md:text-lg leading-none whitespace-nowrap">{{ getSeasonProgress('NBA').played }} <span class="text-[8px] md:text-[10px] text-slate-500 font-normal">/ 82</span></div>
          <span v-if="getSeasonProgress('NBA').status.includes('季後賽')" class="absolute -top-1 -right-0.5 md:-top-5 md:right-0 text-[6px] md:text-[8px] bg-red-500/20 text-red-500 px-1 py-0.5 rounded border border-red-500/30 font-black animate-pulse whitespace-nowrap">{{ locale === 'zh-TW' ? '季後賽' : 'Postseason' }}</span>
        </div>
      </div>

      <!-- Live badge & Sync -->
      <div class="hidden lg:flex flex-col items-end shrink-0 ml-auto">
        <div class="flex items-center space-x-2 bg-green-900/20 border border-green-800/50 rounded-full px-4 py-1.5 mb-1">
          <span class="w-2 h-2 rounded-full bg-green-400 animate-pulse"></span>
          <span class="text-green-400 font-bold text-[11px] tracking-wide uppercase">Sports Live</span>
        </div>
        <span class="text-[10px] text-slate-500 font-mono">{{ locale === 'zh-TW' ? '最後更新' : 'Last Update' }}: {{ lastUpdateStr }}</span>
      </div>
    </div>

    <!-- Filter Toolbar -->
    <div class="min-h-11 md:h-12 border-b border-slate-800 flex items-center px-1.5 md:px-6 shrink-0 bg-[#0a0f1c] w-full">
      <div class="flex w-full items-center overflow-x-auto no-scrollbar flex-nowrap">
        <button 
          v-for="league in (['MLB', 'NBA', '球員', '預測'] as const)"
          :key="league"
          @click="activeLeague = league"
          class="flex-1 min-w-[max-content] h-11 md:h-12 px-3 md:px-4 border-b-2 transition-colors relative text-[10px] md:text-[13px] font-bold whitespace-nowrap text-center shrink-0"
          :class="activeLeague === league ? 'border-blue-400 text-white bg-blue-400/5' : 'border-transparent text-slate-500 hover:text-slate-300'"
        >
          <span class="mr-1 md:mr-2 inline-block">
            {{ league === 'MLB' ? '⚾' : (league === 'NBA' ? '🏀' : (league === '球員' ? '🌟' : '🔮')) }}
          </span>
          {{ league === '球員' ? (locale === 'zh-TW' ? '球員' : 'Players') : (league === '預測' ? (locale === 'zh-TW' ? '預測' : 'Predictions') : league) }}
        </button>
      </div>
    </div>

    <div @scroll="handleScroll" class="flex-1 overflow-y-auto px-4 pb-20 scrollbar-hide">

      <!-- ===== Players Tab ===== -->
      <template v-if="activeLeague === '球員'">
        <div class="mt-4 mb-3 flex items-center gap-2">
          <div class="flex items-center gap-2 shrink-0">
            <span class="text-lg">🌟</span>
            <h2 class="text-sm font-black text-slate-400 tracking-widest uppercase">{{ locale === 'zh-TW' ? 'MLB 關注球員' : 'MLB Watched Players' }}</h2>
          </div>
          
          <div class="hidden md:block w-4"></div>
 
          <!-- Player Sub-Filter & Team Dropdown - Grid for equal proportions -->
          <div class="flex-1 grid grid-cols-4 bg-[#0a0f1c] border border-slate-800 p-0.5 rounded-lg">
            <button 
              v-for="f in ([{k:'all', l: locale === 'zh-TW' ? '全部' : 'All'}, {k:'hitting', l: locale === 'zh-TW' ? '打者' : 'Batters'}, {k:'pitching', l: locale === 'zh-TW' ? '投手' : 'Pitchers'}] as const)"
              :key="f.k"
              @click="playerTypeFilter = f.k"
              class="py-1.5 text-[10px] font-black uppercase tracking-widest rounded-md transition-all whitespace-nowrap text-center"
              :class="playerTypeFilter === f.k ? 'bg-blue-500/10 text-blue-400 shadow-sm' : 'text-slate-500 hover:text-slate-300'"
            >
              {{ f.l }}
            </button>
            
            <!-- Custom Optimized Dropdown in the 4th column -->
            <div class="relative team-dropdown-container border-l border-slate-800/50 flex items-center justify-center">
              <button 
                @click.stop="isTeamMenuOpen = !isTeamMenuOpen"
                class="w-full flex items-center justify-center px-1 py-1 text-[10px] font-black uppercase tracking-tight text-blue-400 hover:text-blue-300 transition-colors"
              >
                <span class="truncate">{{ teamFilter }}</span>
                <span class="ml-1 text-[7px] transition-transform duration-200 shrink-0" :class="{ 'rotate-180': isTeamMenuOpen }">▼</span>
              </button>

              <!-- Dropdown Menu -->
              <transition
                enter-active-class="transition duration-100 ease-out"
                enter-from-class="transform scale-95 opacity-0"
                enter-to-class="transform scale-100 opacity-100"
                leave-active-class="transition duration-75 ease-in"
                leave-from-class="transform scale-100 opacity-100"
                leave-to-class="transform scale-95 opacity-0"
              >
                <div 
                  v-if="isTeamMenuOpen"
                  class="absolute top-full right-0 mt-1 w-32 max-h-60 overflow-y-auto bg-[#0a0f1c] border border-slate-800 rounded-lg shadow-2xl z-50 scrollbar-hide flex flex-col animate-in fade-in zoom-in duration-200"
                >
                  <!-- Search Input -->
                  <div class="sticky top-0 p-1 bg-[#0a0f1c] border-b border-slate-800 z-10">
                    <input 
                      v-model="teamSearchQuery"
                      :placeholder="locale === 'zh-TW' ? '搜尋...' : 'Search...'"
                      class="w-full bg-slate-900/50 border border-slate-800 rounded px-2 py-1 text-[9px] text-slate-300 focus:outline-none focus:border-blue-500/50"
                      @click.stop
                    />
                  </div>
                  
                  <div class="flex-1 overflow-y-auto scrollbar-hide py-1">
                    <button
                      v-for="team in filteredAvailableTeams"
                      :key="team"
                      @click="teamFilter = team; isTeamMenuOpen = false; teamSearchQuery = ''"
                      class="w-full text-left px-3 py-2 text-[10px] font-bold uppercase transition-colors"
                      :class="teamFilter === team ? 'bg-blue-600 text-white' : 'text-slate-400 hover:bg-slate-800/50 hover:text-slate-200'"
                    >
                      {{ team }}
                    </button>
                    <div v-if="filteredAvailableTeams.length === 0" class="px-3 py-4 text-[9px] text-slate-600 text-center uppercase">
                      {{ locale === 'zh-TW' ? '查無球隊' : 'No Teams' }}
                    </div>
                  </div>
                </div>
              </transition>
            </div>
          </div>
        </div>

        <div class="space-y-8">
          <div v-for="(players, team) in groupedPlayers" :key="team" class="space-y-4">
            <!-- Team Header -->
            <div class="flex items-center gap-3">
              <div class="bg-blue-600 px-3 py-1 rounded-md text-[10px] font-black text-white shadow-lg shadow-blue-500/20">{{ team }}</div>
              <div class="flex-1 h-px bg-slate-800/50"></div>
              <div class="text-[10px] text-slate-500 font-mono">{{ players.length }} {{ locale === 'zh-TW' ? '員' : 'Players' }}</div>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div v-for="player in players" :key="player.id" class="flex flex-col bg-[#0a0f1c] border border-blue-900/10 rounded-xl overflow-hidden shadow-lg relative hover:border-blue-500/30 transition-all group">
                <div class="absolute inset-0 bg-gradient-to-br from-blue-500/5 to-transparent opacity-50 pointer-events-none"></div>
                
                <div class="flex items-center p-4 border-b border-slate-800/80">
                  <img :src="player.headshot || getPlayerFallbackAvatar(player.name)" @error="onPlayerAvatarError($event, player.name)" class="w-14 h-14 rounded-full bg-slate-800 border-2 border-slate-700 object-cover mr-4 group-hover:border-blue-500/50 transition-colors" />
                  <div class="flex-1 flex flex-col sm:flex-row sm:items-center justify-between mr-2">
                    <div>
                      <h3 class="text-white font-bold">{{ player.name }}</h3>
                      <span class="text-xs text-blue-400 font-black tracking-widest">{{ player.team }}</span>
                    </div>
                    <!-- Toggle Button -->
                    <div v-if="player.hitting && player.pitching" class="bg-black/40 p-0.5 rounded-lg flex items-center border border-slate-800 mt-2 sm:mt-0 w-max">
                      <button @click="player.activeStatType = 'hitting'" :class="player.activeStatType === 'hitting' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-500 hover:text-slate-300'" class="px-2 py-1 text-[9px] font-bold uppercase rounded transition-all">{{ locale === 'zh-TW' ? '打擊' : 'Hitting' }}</button>
                      <button @click="player.activeStatType = 'pitching'" :class="player.activeStatType === 'pitching' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-500 hover:text-slate-300'" class="px-2 py-1 text-[9px] font-bold uppercase rounded transition-all">{{ locale === 'zh-TW' ? '投球' : 'Pitching' }}</button>
                    </div>
                  </div>
                  <button @click="fetchPlayerStats(true)" class="p-1.5 text-slate-500 hover:text-white rounded transition-colors self-start sm:self-auto" :title="locale === 'zh-TW' ? '重新整理' : 'Refresh'">
                    <svg v-if="player.loading" class="animate-spin w-4 h-4 text-blue-500" viewBox="0 0 24 24" fill="none"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"/><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"/></svg>
                    <svg v-else class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"></path></svg>
                  </button>
                </div>

                <div class="p-4 flex-1">
                  <div v-if="player.loading && !player.hitting && !player.pitching" class="flex justify-center items-center py-6">
                    <span class="text-slate-500 text-xs text-center border border-slate-800/50 bg-slate-900/50 rounded w-full py-4 animate-pulse">{{ locale === 'zh-TW' ? '載入數據中...' : 'Loading Stats...' }}</span>
                  </div>
                  
                  <div v-else-if="player.error" class="flex justify-center items-center py-6 text-red-400 text-xs text-center border border-red-500/20 bg-red-500/5 rounded">
                    {{ player.error }}
                  </div>

                  <div v-else class="space-y-4">
                    <!-- Hitting Stats -->
                    <div v-if="player.hitting && player.activeStatType === 'hitting'">
                      <h4 class="text-[10px] text-slate-500 font-bold uppercase tracking-widest mb-2 border-b border-slate-800 pb-1 flex justify-between">
                        <span>{{ locale === 'zh-TW' ? '打擊成績' : 'Hitting Stats' }} (Hitting)</span>
                        <span class="text-blue-400/80">{{ player.hitting.year }} {{ locale === 'zh-TW' ? '賽季' : 'Season' }}</span>
                      </h4>
                      <div class="grid grid-cols-3 gap-2 text-center">
                        <div class="bg-blue-900/10 rounded-lg py-2"><p class="text-[9px] text-slate-500 font-bold uppercase">AVG</p><p class="text-sm font-black text-white">{{ player.hitting.avg || '.000' }}</p></div>
                        <div class="bg-blue-900/10 rounded-lg py-2"><p class="text-[9px] text-slate-500 font-bold uppercase">HR</p><p class="text-sm font-black text-rose-400">{{ player.hitting.homeRuns || '0' }}</p></div>
                        <div class="bg-blue-900/10 rounded-lg py-2"><p class="text-[9px] text-slate-500 font-bold uppercase">RBI</p><p class="text-sm font-black text-emerald-400">{{ player.hitting.rbi || '0' }}</p></div>
                        <div class="bg-blue-900/5 border border-slate-800/50 rounded-lg py-1.5"><p class="text-[8px] text-slate-600 font-bold uppercase">G ({{ locale === 'zh-TW' ? '場次' : 'GP' }})</p><p class="text-xs font-black text-slate-300">{{ player.hitting.gamesPlayed || '0' }}</p></div>
                        <div class="bg-blue-900/5 border border-slate-800/50 rounded-lg py-1.5"><p class="text-[8px] text-slate-600 font-bold uppercase">AB ({{ locale === 'zh-TW' ? '打數' : 'AB' }})</p><p class="text-xs font-black text-slate-300">{{ player.hitting.atBats || '0' }}</p></div>
                        <div class="bg-blue-900/5 border border-slate-800/50 rounded-lg py-1.5"><p class="text-[8px] text-slate-600 font-bold uppercase">OPS</p><p class="text-xs font-black text-sky-400">{{ player.hitting.ops || '.000' }}</p></div>
                      </div>
                    </div>

                    <!-- Pitching Stats -->
                    <div v-if="player.pitching && player.activeStatType === 'pitching'">
                      <h4 class="text-[10px] text-slate-500 font-bold uppercase tracking-widest mb-2 border-b border-slate-800 pb-1 flex justify-between">
                        <span>{{ locale === 'zh-TW' ? '投球成績' : 'Pitching Stats' }} (Pitching)</span>
                        <span class="text-indigo-400/80">{{ player.pitching.year }} {{ locale === 'zh-TW' ? '賽季' : 'Season' }}</span>
                      </h4>
                      <div class="grid grid-cols-3 gap-2 text-center">
                        <div class="bg-indigo-900/10 rounded-lg py-2"><p class="text-[9px] text-slate-500 font-bold uppercase">ERA</p><p class="text-sm font-black text-rose-400">{{ player.pitching.era || '0.00' }}</p></div>
                        <div class="bg-indigo-900/10 rounded-lg py-2"><p class="text-[9px] text-slate-500 font-bold uppercase">W-L</p><p class="text-sm font-black text-white">{{ player.pitching.wins || '0' }}-{{ player.pitching.losses || '0' }}</p></div>
                        <div class="bg-indigo-900/10 rounded-lg py-2"><p class="text-[9px] text-slate-500 font-bold uppercase">SO</p><p class="text-sm font-black text-emerald-400">{{ player.pitching.strikeOuts || '0' }}</p></div>
                        <div class="bg-indigo-900/5 border border-slate-800/50 rounded-lg py-1.5"><p class="text-[8px] text-slate-600 font-bold uppercase">G ({{ locale === 'zh-TW' ? '場次' : 'GP' }})</p><p class="text-xs font-black text-slate-300">{{ player.pitching.gamesPlayed || '0' }}</p></div>
                        <div class="bg-indigo-900/5 border border-slate-800/50 rounded-lg py-1.5"><p class="text-[8px] text-slate-600 font-bold uppercase">IP ({{ locale === 'zh-TW' ? '局數' : 'IP' }})</p><p class="text-xs font-black text-slate-300">{{ player.pitching.inningsPitched || '0.0' }}</p></div>
                        <div class="bg-indigo-900/5 border border-slate-800/50 rounded-lg py-1.5"><p class="text-[8px] text-slate-600 font-bold uppercase">WHIP</p><p class="text-xs font-black text-sky-400">{{ player.pitching.whip || '0.00' }}</p></div>
                      </div>
                    </div>

                    <div v-if="!player.hitting && !player.pitching" class="text-center text-slate-500 text-xs py-4 border border-slate-800/40 rounded-lg bg-slate-900/20">
                      {{ locale === 'zh-TW' ? '尚未有本賽季數據' : 'No stats for this season' }}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>

      <!-- ===== MLB Tab ===== -->
      <template v-if="activeLeague === 'MLB'">
        <div class="mt-4 mb-3 flex items-center gap-2">
          <span class="text-lg">⚾</span>
          <h2 class="text-sm font-black text-slate-400 tracking-widest uppercase">{{ locale === 'zh-TW' ? 'MLB 美國職棒' : 'MLB Baseball' }}</h2>
          <div class="flex-1 h-px bg-slate-800 ml-1 mr-2"></div>
          
          <!-- Sort Toggle (MLB) -->
          <button @click="cycleSort" class="flex items-center space-x-1.5 px-2 py-1 bg-[#111827] border border-slate-700 rounded-md transition-all hover:border-blue-500 group active:scale-95">
            <span class="text-xs">{{ currentSort.icon }}</span>
            <span class="text-[11px] font-black text-slate-400 group-hover:text-blue-400 uppercase tracking-tight">{{ currentSort.label }}</span>
          </button>
        </div>

        <!-- MLB Playoff Standings (Top) -->
        <div v-if="mlbStandings.length > 0" class="mb-6 space-y-3 px-0.5">
           <div class="flex items-center justify-between">
             <div class="flex items-center gap-2">
               <h3 class="text-white font-black text-sm flex items-center gap-2">🏆 {{ locale === 'zh-TW' ? '季後賽' : 'Playoffs' }}</h3>
               <span class="text-[9px] font-black text-slate-600 tracking-widest uppercase">{{ locale === 'zh-TW' ? '聯盟前八強' : 'AL / NL Top 8' }}</span>
             </div>
             <span class="text-[8px] font-black text-slate-500 bg-slate-800/50 px-1.5 py-0.5 rounded border border-slate-800 uppercase tracking-tighter">Daily Cached</span>
           </div>
           <div class="flex flex-col sm:flex-row gap-3">
              <div v-for="league in mlbStandings" :key="league.name" class="flex-1 overflow-hidden bg-[#0a0f1c]/60 rounded-xl border border-slate-800/40 shadow-sm">
                 <div class="bg-slate-800/30 px-3 py-1 text-[9px] font-black text-slate-500 border-b border-slate-800/40 tracking-wider uppercase text-center">
                   {{ league.name.replace(' League', '') }}
                 </div>
                 <div class="divide-y divide-slate-800/20">
                    <div v-for="(entry, index) in league.standings.entries.slice(0, 8)" :key="entry.team.id" 
                         class="flex items-center justify-between px-3 py-1 text-xs hover:bg-slate-800/30 transition-colors">
                      <div class="flex items-center gap-2 w-full overflow-hidden">
                        <span class="font-mono font-black text-[9px] w-2.5 shrink-0 text-center" 
                              :class="Number(index) < 6 ? 'text-amber-500' : 'text-slate-600'">{{ Number(index) + 1 }}</span>
                        <img :src="getMlbLogo(entry.team.displayName)" class="w-4 h-4 rounded-full bg-white object-contain p-0.5 shrink-0" />
                        <span class="text-slate-200 font-bold truncate text-[10px]">{{ entry.team.name }}</span>
                      </div>
                      <div class="flex items-center gap-2 shrink-0 font-mono text-[9px] font-black">
                         <span class="text-slate-500 w-8 text-right tracking-tighter">
                           {{ entry.stats.find((s:any)=>s.name==='wins')?.value }}-{{ entry.stats.find((s:any)=>s.name==='losses')?.value }}
                         </span>
                      </div>
                    </div>
                 </div>
              </div>
           </div>
        </div>

        <!-- MLB Loading -->
        <div v-if="mlbLoading" class="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div v-for="n in 4" :key="n" class="skeleton-shimmer-container bg-[#0a0f1c]/50 rounded-2xl border border-slate-800/60 p-4 h-48 flex flex-col justify-between">
            <div class="flex items-center justify-between">
              <div class="w-20 h-4 skeleton-block"></div>
              <div class="w-16 h-4 skeleton-block"></div>
            </div>
            <div class="flex items-center justify-between gap-6 py-2">
              <div class="flex items-center gap-3">
                <div class="w-8 h-8 rounded-full skeleton-block"></div>
                <div class="w-24 h-4 skeleton-block"></div>
              </div>
              <div class="w-10 h-6 skeleton-block"></div>
            </div>
            <div class="flex items-center justify-between gap-6 py-2">
              <div class="flex items-center gap-3">
                <div class="w-8 h-8 rounded-full skeleton-block"></div>
                <div class="w-24 h-4 skeleton-block"></div>
              </div>
              <div class="w-10 h-6 skeleton-block"></div>
            </div>
            <div class="flex justify-between items-center pt-2 border-t border-slate-800/40">
              <div class="w-24 h-4 skeleton-block"></div>
              <div class="w-32 h-4 skeleton-block"></div>
            </div>
          </div>
        </div>

        <!-- MLB Error -->
        <div v-else-if="mlbError" class="py-12 text-center px-4">
          <div class="bg-red-500/5 border border-red-500/20 rounded-2xl p-6 max-w-sm mx-auto">
            <div class="text-3xl mb-3">⚠️</div>
            <p class="text-red-400 font-bold mb-1">{{ mlbError }}</p>
            <p class="text-slate-500 text-xs leading-relaxed" v-if="isQuotaExceeded">
              {{ locale === 'zh-TW' ? '免費版 API 的月度額度已用盡。數據將在下個月重置，或請更換 API KEY。' : 'Free API monthly quota exceeded. Data will reset next month, or please replace the API KEY.' }}
            </p>
            <p class="text-slate-500 text-xs" v-else>{{ locale === 'zh-TW' ? '連線發生問題，請稍後再試。' : 'Connection problem, please try again later.' }}</p>
          </div>
        </div>

        <!-- MLB Empty -->
        <div v-else-if="mlbGames.length === 0"
          class="py-8 flex flex-col items-center gap-2 bg-slate-900/40 rounded-2xl border border-slate-800 text-center">
          <span class="text-4xl">⚾</span>
          <p class="text-slate-500 font-bold text-sm">{{ locale === 'zh-TW' ? '目前無 MLB 賽事' : 'No MLB Games Scheduled' }}</p>
          <p class="text-slate-600 text-xs">{{ locale === 'zh-TW' ? '請稍後再查詢' : 'Please check back later' }}</p>
        </div>

        <!-- MLB Games Grid -->
        <div v-else class="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div v-for="game in sortedMlbGames" :key="game.id"
          class="glass-glow-hover bg-[#0a0f1c] rounded-2xl border border-slate-800/60 p-4 relative overflow-hidden group">
          <div class="absolute top-0 right-0 w-28 h-28 bg-blue-500/5 blur-3xl rounded-full translate-x-10 -translate-y-10 group-hover:bg-blue-500/8 pointer-events-none"></div>

          <!-- Time & Status -->
          <div class="flex items-center justify-between mb-3 text-xs">
            <div class="flex items-center gap-2 px-2.5 py-1 rounded-full border shadow-sm transition-all"
              :class="getLiveStatus(game, 'MLB').isLive ? 'bg-rose-500/10 border-rose-500/30 text-rose-400' : 'bg-slate-900/60 border-slate-800 text-slate-400'">
              
              <template v-if="getLiveStatus(game, 'MLB').isLive">
                <span class="relative flex h-2 w-2">
                  <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
                  <span class="relative inline-flex rounded-full h-2 w-2 bg-rose-500 shadow-sm"></span>
                </span>
                
                <div class="flex items-center gap-3">
                  <!-- Inning Label -->
                  <span class="font-black tracking-widest text-[11px] flex items-center gap-1">
                    <span v-if="getLiveStatus(game, 'MLB').label.includes('↑')" class="text-sky-400 text-sm font-black">↑</span>
                    <span v-else-if="getLiveStatus(game, 'MLB').label.includes('↓')" class="text-amber-400 text-sm font-black">↓</span>
                    {{ getLiveStatus(game, 'MLB').label.replace('↑','').replace('↓','') }}
                  </span>

                  <!-- Base Diamond & Outs -->
                  <div v-if="getLiveStatus(game, 'MLB').situation" class="flex items-center gap-2.5 pl-2 border-l border-white/10 h-4 translate-y-[0.5px]">
                    <!-- Bases SVG -->
                    <div class="relative w-[18px] h-[18px] flex items-center justify-center">
                      <!-- 2nd Base -->
                      <div class="absolute top-[1.5px] w-[5.5px] h-[5.5px] rotate-45 border border-white/20 transition-colors duration-300"
                        :class="getLiveStatus(game, 'MLB').situation.onSecond ? 'bg-amber-400 border-amber-400 shadow-[0_0_5px_rgba(251,191,36,0.6)]' : 'bg-transparent'"></div>
                      <!-- 3rd Base -->
                      <div class="absolute left-[1.5px] w-[5.5px] h-[5.5px] rotate-45 border border-white/20 transition-colors duration-300"
                        :class="getLiveStatus(game, 'MLB').situation.onThird ? 'bg-amber-400 border-amber-400 shadow-[0_0_5px_rgba(251,191,36,0.6)]' : 'bg-transparent'"></div>
                      <!-- 1st Base -->
                      <div class="absolute right-[1.5px] w-[5.5px] h-[5.5px] rotate-45 border border-white/20 transition-colors duration-300"
                        :class="getLiveStatus(game, 'MLB').situation.onFirst ? 'bg-amber-400 border-amber-400 shadow-[0_0_5px_rgba(251,191,36,0.6)]' : 'bg-transparent'"></div>
                    </div>

                    <!-- Outs Dots -->
                    <div class="flex gap-1 items-center mb-[-1px]">
                      <div v-for="i in 3" :key="i" class="w-1.5 h-1.5 rounded-full transition-colors duration-300"
                        :class="i <= (getLiveStatus(game, 'MLB').situation.outs || 0) ? 'bg-rose-500 shadow-[0_0_5px_rgba(244,63,94,0.5)]' : 'bg-slate-700'"></div>
                    </div>
                  </div>
                </div>
              </template>
              
              <template v-else>
                <div class="flex items-center gap-1.5 opacity-80">
                  <svg xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5 text-emerald-400/80" viewBox="0 0 20 20" fill="currentColor">
                    <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-12a1 1 0 10-2 0v4a1 1 0 00.293.707l2.828 2.829a1 1 0 101.415-1.415L11 9.586V6z" clip-rule="evenodd" />
                  </svg>
                  <span class="font-mono">{{ getLiveStatus(game, 'MLB').label }}</span>
                </div>
              </template>
            </div>
            <span class="text-[10px] text-slate-500 bg-slate-800/50 px-2 py-0.5 rounded-full font-black uppercase tracking-widest border border-slate-700/50">MLB</span>
          </div>

          <!-- Teams -->
          <div class="space-y-4">
            <!-- Away -->
            <div class="flex items-center justify-between gap-3">
              <div class="flex items-center gap-3 min-w-0">
                <div class="relative">
                  <img :src="getMlbLogo(game.away_team)" :alt="game.away_team"
                    class="w-11 h-11 rounded-full bg-white object-contain p-1.5 ring-2 ring-black shrink-0 shadow-xl" />
                </div>
                <div class="min-w-0">
                  <div class="text-[9px] text-slate-500 font-black tracking-widest uppercase opacity-60">{{ locale === 'zh-TW' ? '客隊' : 'Away' }}</div>
                  <div class="text-[15px] font-black text-slate-100 truncate tracking-tight">{{ game.away_team }}</div>
                </div>
              </div>
              <div class="flex items-center gap-3">
                <div v-if="getLiveStatus(game, 'MLB').isLive || getLiveStatus(game, 'MLB').isFinal" 
                  class="text-2xl font-black px-2 tabular-nums transition-all"
                  :class="getLiveStatus(game, 'MLB').isLive ? 'text-white' : 'text-slate-500'">
                  {{ getLiveStatus(game, 'MLB').scores?.away }}
                </div>
                <div @click.stop="openBookmaker('MLB')" class="shrink-0 min-w-[66px] text-center px-2 py-1.5 rounded-lg border-2 font-black font-mono text-[13px] shadow-sm transition-all active:scale-95 cursor-pointer hover:scale-105 hover:bg-slate-800/80 hover:border-slate-500"
                  :class="[getOddsStyle(getOdds(game, game.away_team)).bg, getOddsStyle(getOdds(game, game.away_team)).text]">
                  {{ getOdds(game, game.away_team) }}
                </div>
              </div>
            </div>

            <div class="relative flex items-center gap-3">
              <div class="flex-1 h-[1px] bg-gradient-to-r from-transparent via-slate-800 to-transparent"></div>
              <span class="text-[9px] font-black text-slate-700 tracking-tighter uppercase px-2 py-0.5 border border-slate-800/50 rounded-full italic">VS</span>
              <div class="flex-1 h-[1px] bg-gradient-to-l from-transparent via-slate-800 to-transparent"></div>
            </div>

            <!-- Home -->
            <div class="flex items-center justify-between gap-3">
              <div class="flex items-center gap-3 min-w-0">
                <div class="relative">
                  <img :src="getMlbLogo(game.home_team)" :alt="game.home_team"
                    class="w-11 h-11 rounded-full bg-white object-contain p-1.5 ring-2 ring-black shrink-0 shadow-xl" />
                </div>
                <div class="min-w-0">
                  <div class="text-[9px] text-slate-500 font-black tracking-widest uppercase opacity-60">{{ locale === 'zh-TW' ? '主隊' : 'Home' }}</div>
                  <div class="text-[15px] font-black text-slate-100 truncate tracking-tight">{{ game.home_team }}</div>
                </div>
              </div>
              <div class="flex items-center gap-3">
                <div v-if="getLiveStatus(game, 'MLB').isLive || getLiveStatus(game, 'MLB').isFinal" 
                  class="text-2xl font-black px-2 tabular-nums transition-all"
                  :class="getLiveStatus(game, 'MLB').isLive ? 'text-white' : 'text-slate-500'">
                  {{ getLiveStatus(game, 'MLB').scores?.home }}
                </div>
                <div @click.stop="openBookmaker('MLB')" class="shrink-0 min-w-[66px] text-center px-2 py-1.5 rounded-lg border-2 font-black font-mono text-[13px] shadow-sm transition-all active:scale-95 cursor-pointer hover:scale-105 hover:bg-slate-800/80 hover:border-slate-500"
                  :class="[getOddsStyle(getOdds(game, game.home_team)).bg, getOddsStyle(getOdds(game, game.home_team)).text]">
                  {{ getOdds(game, game.home_team) }}
                </div>
              </div>
            </div>
          </div>

          <!-- Win Probability Bar -->
          <div class="mt-4 pt-3 border-t border-slate-800/60">
            <div class="flex justify-between items-center mb-1.5 text-[10px] font-bold">
              <span :class="getWinProb(game, game.away_team, game.home_team).away >= 50 ? 'text-green-400' : 'text-red-400'">
                {{ game.away_team.split(' ').slice(-1)[0] }} {{ getWinProb(game, game.away_team, game.home_team).away }}%
              </span>
              <span class="text-slate-600 tracking-widest">{{ locale === 'zh-TW' ? '市場勝率' : 'Market Win Prob' }}</span>
              <span :class="getWinProb(game, game.away_team, game.home_team).home >= 50 ? 'text-green-400' : 'text-red-400'">
                {{ getWinProb(game, game.away_team, game.home_team).home }}% {{ game.home_team.split(' ').slice(-1)[0] }}
              </span>
            </div>
            <div class="w-full h-2 rounded-full bg-slate-800 overflow-hidden flex">
              <div class="h-full rounded-l-full transition-all duration-700"
                :class="getWinProb(game, game.away_team, game.home_team).away >= 50 ? 'bg-green-500' : 'bg-red-500'"
                :style="{ width: getWinProb(game, game.away_team, game.home_team).away + '%' }"
              ></div>
              <div class="h-full rounded-r-full transition-all duration-700"
                :class="getWinProb(game, game.away_team, game.home_team).home >= 50 ? 'bg-green-500' : 'bg-red-500'"
                :style="{ width: getWinProb(game, game.away_team, game.home_team).home + '%' }"
              ></div>
            </div>
            
            <!-- Prediction Action Row -->
            <div class="mt-3 pt-2.5 border-t border-slate-800/40 flex justify-between items-center text-[10px]">
              <span class="text-slate-500 font-bold flex items-center gap-1">
                <span class="neon-blink">{{ locale === 'zh-TW' ? '模擬預測' : 'Mock Predict' }}</span>
                <span v-if="getPredictedOutcome(game.id) !== undefined" 
                      class="px-1.5 py-0.5 rounded text-[8px] font-black uppercase ml-1"
                      :class="getPredictedOutcome(game.id)?.status === 'won' 
                        ? 'bg-green-950/50 text-green-400 border border-green-500/10' 
                        : (getPredictedOutcome(game.id)?.status === 'lost' 
                          ? 'bg-red-950/50 text-red-400 border border-red-500/10' 
                          : 'bg-blue-950/50 text-blue-400 border border-blue-500/10')">
                  {{ getPredictedOutcome(game.id)?.status === 'won' 
                    ? (locale === 'zh-TW' ? '獲勝' : 'Won') 
                    : (getPredictedOutcome(game.id)?.status === 'lost' 
                      ? (locale === 'zh-TW' ? '失敗' : 'Lost') 
                      : (locale === 'zh-TW' ? '預測中' : 'Pending')) }}
                </span>
              </span>
              <div class="flex gap-1.5">
                <button 
                  @click="handlePredict(game, 'MLB', 'away')"
                  :disabled="getPredictedOutcome(game.id) !== undefined || getLiveStatus(game, 'MLB').isFinal || getLiveStatus(game, 'MLB').isLive || new Date(game.commence_time).getTime() < Date.now()"
                  class="px-2.5 py-1 rounded text-[9px] font-black transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed uppercase"
                  :class="getPredictedOutcome(game.id)?.predicted_outcome === 'away' 
                    ? 'bg-blue-600 text-white border border-blue-500 shadow-md shadow-blue-500/20' 
                    : (getPredictedOutcome(game.id) !== undefined 
                      ? 'bg-slate-900/40 text-slate-600 border border-slate-900/60' 
                      : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800')"
                >
                  {{ game.away_team.split(' ').slice(-1)[0] }}
                </button>
                <button 
                  @click="handlePredict(game, 'MLB', 'home')"
                  :disabled="getPredictedOutcome(game.id) !== undefined || getLiveStatus(game, 'MLB').isFinal || getLiveStatus(game, 'MLB').isLive || new Date(game.commence_time).getTime() < Date.now()"
                  class="px-2.5 py-1 rounded text-[9px] font-black transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed uppercase"
                  :class="getPredictedOutcome(game.id)?.predicted_outcome === 'home' 
                    ? 'bg-blue-600 text-white border border-blue-500 shadow-md shadow-blue-500/20' 
                    : (getPredictedOutcome(game.id) !== undefined 
                      ? 'bg-slate-900/40 text-slate-600 border border-slate-900/60' 
                      : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800')"
                >
                  {{ game.home_team.split(' ').slice(-1)[0] }}
                </button>
              </div>
            </div>
          </div>

        </div>
        </div>
      </template>

      <!-- ===== NBA Tab ===== -->
      <template v-if="activeLeague === 'NBA'">
        <div class="mt-4 mb-3 flex items-center gap-2">
          <span class="text-lg">🏀</span>
          <h2 class="text-sm font-black text-slate-400 tracking-widest uppercase">{{ locale === 'zh-TW' ? 'NBA 美國職籃' : 'NBA Basketball' }}</h2>
          <div class="flex-1 h-px bg-slate-800 ml-1 mr-2"></div>

          <!-- Sort Toggle (NBA) -->
          <button @click="cycleSort" class="flex items-center space-x-1.5 px-2 py-1 bg-[#111827] border border-slate-700 rounded-md transition-all hover:border-orange-500 group active:scale-95">
            <span class="text-xs">{{ currentSort.icon }}</span>
            <span class="text-[11px] font-black text-slate-400 group-hover:text-orange-400 uppercase tracking-tight">{{ currentSort.label }}</span>
          </button>
        </div>

        <!-- NBA Playoff Standings (Top) -->
        <div v-if="nbaStandings.length > 0" class="mb-6 space-y-3 px-0.5">
           <div class="flex items-center justify-between">
             <div class="flex items-center gap-2">
               <h3 class="text-white font-black text-sm flex items-center gap-2">🏆 {{ locale === 'zh-TW' ? '季後賽' : 'Playoffs' }}</h3>
                <span class="text-[9px] font-black text-slate-600 tracking-widest uppercase">{{ locale === 'zh-TW' ? '分區前八強' : 'East / West Top 8' }}</span>
             </div>
             <span class="text-[8px] font-black text-slate-500 bg-slate-800/50 px-1.5 py-0.5 rounded border border-slate-800 uppercase tracking-tighter">Daily Cached</span>
           </div>
           <div class="flex flex-col sm:flex-row gap-3">
              <div v-for="conference in nbaStandings" :key="conference.name" class="flex-1 overflow-hidden bg-[#0a0f1c]/60 rounded-xl border border-slate-800/40 shadow-sm">
                 <div class="bg-slate-800/30 px-3 py-1 text-[9px] font-black text-slate-500 border-b border-slate-800/40 tracking-wider uppercase text-center">
                   {{ conference.name.replace(' Conference', '') }}
                 </div>
                 <div class="divide-y divide-slate-800/20">
                    <div v-for="(entry, index) in conference.standings.entries.slice(0, 8)" :key="entry.team.id" 
                         class="flex items-center justify-between px-3 py-1 text-xs hover:bg-slate-800/30 transition-colors">
                      <div class="flex items-center gap-2 w-full overflow-hidden">
                        <span class="font-mono font-black text-[9px] w-2.5 shrink-0 text-center" 
                              :class="Number(index) < 6 ? 'text-green-500' : (Number(index) < 8 ? 'text-amber-500' : 'text-slate-600')">{{ Number(index) + 1 }}</span>
                        <img :src="getNbaLogo(entry.team.displayName)" class="w-4 h-4 rounded-full bg-white object-contain p-0.5 shrink-0" />
                        <span class="text-slate-200 font-bold truncate text-[10px]">{{ entry.team.name }}</span>
                      </div>
                      <div class="flex items-center gap-2 shrink-0 font-mono text-[9px] font-black">
                         <span class="text-slate-500 w-8 text-right tracking-tighter">
                           {{ entry.stats.find((s:any)=>s.name==='wins')?.value }}-{{ entry.stats.find((s:any)=>s.name==='losses')?.value }}
                         </span>
                      </div>
                    </div>
                 </div>
              </div>
           </div>
        </div>

        <!-- NBA Loading -->
        <div v-if="nbaLoading" class="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div v-for="n in 4" :key="n" class="skeleton-shimmer-container bg-[#0a0f1c]/50 rounded-2xl border border-slate-800/60 p-4 h-48 flex flex-col justify-between">
            <div class="flex items-center justify-between">
              <div class="w-20 h-4 skeleton-block"></div>
              <div class="w-16 h-4 skeleton-block"></div>
            </div>
            <div class="flex items-center justify-between gap-6 py-2">
              <div class="flex items-center gap-3">
                <div class="w-8 h-8 rounded-full skeleton-block"></div>
                <div class="w-24 h-4 skeleton-block"></div>
              </div>
              <div class="w-10 h-6 skeleton-block"></div>
            </div>
            <div class="flex items-center justify-between gap-6 py-2">
              <div class="flex items-center gap-3">
                <div class="w-8 h-8 rounded-full skeleton-block"></div>
                <div class="w-24 h-4 skeleton-block"></div>
              </div>
              <div class="w-10 h-6 skeleton-block"></div>
            </div>
            <div class="flex justify-between items-center pt-2 border-t border-slate-800/40">
              <div class="w-24 h-4 skeleton-block"></div>
              <div class="w-32 h-4 skeleton-block"></div>
            </div>
          </div>
        </div>

        <!-- NBA Error -->
        <div v-else-if="nbaError" class="py-12 text-center px-4">
          <div class="bg-orange-500/5 border border-orange-500/20 rounded-2xl p-6 max-w-sm mx-auto">
            <div class="text-3xl mb-3">⚠️</div>
            <p class="text-orange-400 font-bold mb-1">{{ nbaError }}</p>
            <p class="text-slate-500 text-xs leading-relaxed" v-if="isQuotaExceeded">
              {{ locale === 'zh-TW' ? '免費版 API 的月度額度已用盡。數據將在下個月重置，或請更換 API KEY。' : 'Free API monthly quota exceeded. Data will reset next month, or please replace the API KEY.' }}
            </p>
            <p class="text-slate-500 text-xs" v-else>{{ locale === 'zh-TW' ? '連線發生問題，請稍後再試。' : 'Connection problem, please try again later.' }}</p>
          </div>
        </div>

        <!-- NBA Empty -->
        <div v-else-if="nbaGames.length === 0"
          class="py-8 flex flex-col items-center gap-2 bg-slate-900/40 rounded-2xl border border-slate-800 text-center">
          <span class="text-4xl">🏀</span>
          <p class="text-slate-500 font-bold text-sm">{{ locale === 'zh-TW' ? '目前無 NBA 賽事' : 'No NBA Games Scheduled' }}</p>
          <p class="text-slate-600 text-xs">{{ locale === 'zh-TW' ? '請稍後再查詢' : 'Please check back later' }}</p>
        </div>

        <!-- NBA Games Grid -->
        <div v-else class="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div v-for="game in sortedNbaGames" :key="game.id"
          class="glass-glow-hover bg-[#0a0f1c] rounded-2xl border border-slate-800/60 p-4 relative overflow-hidden group">
          <div class="absolute top-0 right-0 w-28 h-28 bg-orange-500/5 blur-3xl rounded-full translate-x-10 -translate-y-10 group-hover:bg-orange-500/8 pointer-events-none"></div>

          <!-- Time & Status -->
          <div class="flex items-center justify-between mb-3 text-xs">
            <div class="flex items-center gap-1.5 px-2.5 py-1 rounded-full border shadow-sm transition-all"
              :class="getLiveStatus(game, 'NBA').isLive ? 'bg-rose-500/10 border-rose-500/30 text-rose-400' : 'bg-slate-900/60 border-slate-800 text-slate-400'">
              
              <template v-if="getLiveStatus(game, 'NBA').isLive">
                <span class="relative flex h-2 w-2">
                  <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
                  <span class="relative inline-flex rounded-full h-2 w-2 bg-rose-500 shadow-sm"></span>
                </span>
                <div class="flex items-center gap-3">
                  <span class="font-black tracking-widest text-[11px] uppercase">
                    {{ getLiveStatus(game, 'NBA').label }}
                  </span>
                  
                  <!-- NBA Situation (Option B: Possession & Bonus) -->
                  <div v-if="getLiveStatus(game, 'NBA').situation" class="flex items-center gap-2 pl-2 border-l border-white/10 h-4 translate-y-[0.5px]">
                    <!-- Possession Arrow Icon -->
                    <div class="flex items-center gap-1">
                      <!-- Left Arrow (Away) -->
                      <svg v-if="getLiveStatus(game, 'NBA').situation.possession === getLiveStatus(game, 'NBA').competitors.find((c:any) => c.homeAway === 'away')?.id" 
                        xmlns="http://www.w3.org/2000/svg" class="h-3 w-3 text-amber-500 animate-pulse" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="4">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M15 19l-7-7 7-7" />
                      </svg>
                      <!-- Right Arrow (Home) -->
                      <svg v-if="getLiveStatus(game, 'NBA').situation.possession === getLiveStatus(game, 'NBA').competitors.find((c:any) => c.homeAway === 'home')?.id" 
                        xmlns="http://www.w3.org/2000/svg" class="h-3 w-3 text-amber-500 animate-pulse" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="4">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7" />
                      </svg>
                    </div>

                    <!-- Bonus Indicator -->
                    <div v-if="getLiveStatus(game, 'NBA').situation.homeBonus || getLiveStatus(game, 'NBA').situation.awayBonus" 
                      class="flex items-center px-1.5 py-0.5 bg-rose-600 rounded-sm text-[8px] font-black text-white leading-none tracking-tighter shadow-[0_0_5px_rgba(225,29,72,0.4)]">
                      BONUS
                    </div>
                  </div>
                </div>
              </template>
              
              <template v-else>
                <div class="flex items-center gap-1.5 opacity-80">
                  <svg xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5 text-orange-400/80" viewBox="0 0 20 20" fill="currentColor">
                    <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-12a1 1 0 10-2 0v4a1 1 0 00.293.707l2.828 2.829a1 1 0 101.415-1.415L11 9.586V6z" clip-rule="evenodd" />
                  </svg>
                  <span class="font-mono">{{ getLiveStatus(game, 'NBA').label }}</span>
                </div>
              </template>
            </div>
            <span class="text-[10px] text-slate-500 bg-slate-800/50 px-2 py-0.5 rounded-full font-black uppercase tracking-widest border border-slate-700/50">NBA</span>
          </div>

          <!-- Teams -->
          <div class="space-y-4">
            <!-- Away -->
            <div class="flex items-center justify-between gap-3">
              <div class="flex items-center gap-3 min-w-0">
                <img :src="getNbaLogo(game.away_team)" :alt="game.away_team"
                  class="w-11 h-11 rounded-full bg-white object-contain p-1.5 ring-2 ring-black shrink-0 shadow-xl" />
                <div class="min-w-0">
                  <div class="text-[9px] text-slate-500 font-black tracking-widest uppercase opacity-60">{{ locale === 'zh-TW' ? '客隊' : 'Away' }}</div>
                  <div class="text-[15px] font-black text-slate-100 truncate tracking-tight flex items-center gap-2">
                    {{ game.away_team }}
                    <!-- Possession Light -->
                    <span v-if="getLiveStatus(game, 'NBA').isLive && getLiveStatus(game, 'NBA').situation?.possession === getLiveStatus(game, 'NBA').competitors.find((c:any) => c.homeAway === 'away')?.id" 
                      class="w-2 h-2 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.8)] animate-pulse shrink-0"></span>
                  </div>
                </div>
              </div>
              <div class="flex items-center gap-3">
                <div v-if="getLiveStatus(game, 'NBA').isLive || getLiveStatus(game, 'NBA').isFinal" 
                  class="text-2xl font-black px-2 tabular-nums transition-all"
                  :class="getLiveStatus(game, 'NBA').isLive ? 'text-white' : 'text-slate-500'">
                  {{ getLiveStatus(game, 'NBA').scores?.away }}
                </div>
                <div @click.stop="openBookmaker('NBA')" class="shrink-0 min-w-[66px] text-center px-2 py-1.5 rounded-lg border-2 font-black font-mono text-[13px] shadow-sm transition-all active:scale-95 cursor-pointer hover:scale-105 hover:bg-slate-800/80 hover:border-slate-500"
                  :class="[getOddsStyle(getOdds(game, game.away_team)).bg, getOddsStyle(getOdds(game, game.away_team)).text]">
                  {{ getOdds(game, game.away_team) }}
                </div>
              </div>
            </div>

            <div class="relative flex items-center gap-3">
              <div class="flex-1 h-[1px] bg-gradient-to-r from-transparent via-slate-800 to-transparent"></div>
              <span class="text-[9px] font-black text-slate-700 tracking-tighter uppercase px-2 py-0.5 border border-slate-800/50 rounded-full italic">VS</span>
              <div class="flex-1 h-[1px] bg-gradient-to-l from-transparent via-slate-800 to-transparent"></div>
            </div>

            <!-- Home -->
            <div class="flex items-center justify-between gap-3">
              <div class="flex items-center gap-3 min-w-0">
                <img :src="getNbaLogo(game.home_team)" :alt="game.home_team"
                  class="w-11 h-11 rounded-full bg-white object-contain p-1.5 ring-2 ring-black shrink-0 shadow-xl" />
                <div class="min-w-0">
                  <div class="text-[9px] text-slate-500 font-black tracking-widest uppercase opacity-60">{{ locale === 'zh-TW' ? '主隊' : 'Home' }}</div>
                  <div class="text-[15px] font-black text-slate-100 truncate tracking-tight flex items-center gap-2">
                    {{ game.home_team }}
                    <!-- Possession Light -->
                    <span v-if="getLiveStatus(game, 'NBA').isLive && getLiveStatus(game, 'NBA').situation?.possession === getLiveStatus(game, 'NBA').competitors.find((c:any) => c.homeAway === 'home')?.id" 
                      class="w-2 h-2 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.8)] animate-pulse shrink-0"></span>
                  </div>
                </div>
              </div>
              <div class="flex items-center gap-3">
                <div v-if="getLiveStatus(game, 'NBA').isLive || getLiveStatus(game, 'NBA').isFinal" 
                  class="text-2xl font-black px-2 tabular-nums transition-all"
                  :class="getLiveStatus(game, 'NBA').isLive ? 'text-white' : 'text-slate-500'">
                  {{ getLiveStatus(game, 'NBA').scores?.home }}
                </div>
                <div @click.stop="openBookmaker('NBA')" class="shrink-0 min-w-[66px] text-center px-2 py-1.5 rounded-lg border-2 font-black font-mono text-[13px] shadow-sm transition-all active:scale-95 cursor-pointer hover:scale-105 hover:bg-slate-800/80 hover:border-slate-500"
                  :class="[getOddsStyle(getOdds(game, game.home_team)).bg, getOddsStyle(getOdds(game, game.home_team)).text]">
                  {{ getOdds(game, game.home_team) }}
                </div>
              </div>
            </div>
          </div>

          <!-- Win Probability Bar -->
          <div class="mt-4 pt-3 border-t border-slate-800/60">
            <div class="flex justify-between items-center mb-1.5 text-[10px] font-bold">
              <span :class="getWinProb(game, game.away_team, game.home_team).away >= 50 ? 'text-green-400' : 'text-red-400'">
                {{ game.away_team.split(' ').slice(-1)[0] }} {{ getWinProb(game, game.away_team, game.home_team).away }}%
              </span>
              <span class="text-slate-600 tracking-widest">{{ locale === 'zh-TW' ? '市場勝率' : 'Market Win Prob' }}</span>
              <span :class="getWinProb(game, game.away_team, game.home_team).home >= 50 ? 'text-green-400' : 'text-red-400'">
                {{ getWinProb(game, game.away_team, game.home_team).home }}% {{ game.home_team.split(' ').slice(-1)[0] }}
              </span>
            </div>
            <div class="w-full h-2 rounded-full bg-slate-800 overflow-hidden flex">
              <div class="h-full rounded-l-full transition-all duration-700"
                :class="getWinProb(game, game.away_team, game.home_team).away >= 50 ? 'bg-green-500' : 'bg-red-500'"
                :style="{ width: getWinProb(game, game.away_team, game.home_team).away + '%' }"
              ></div>
              <div class="h-full rounded-r-full transition-all duration-700"
                :class="getWinProb(game, game.away_team, game.home_team).home >= 50 ? 'bg-green-500' : 'bg-red-500'"
                :style="{ width: getWinProb(game, game.away_team, game.home_team).home + '%' }"
              ></div>
            </div>

            <!-- Prediction Action Row -->
            <div class="mt-3 pt-2.5 border-t border-slate-800/40 flex justify-between items-center text-[10px]">
              <span class="text-slate-500 font-bold flex items-center gap-1">
                <span class="neon-blink">{{ locale === 'zh-TW' ? '模擬預測' : 'Mock Predict' }}</span>
                <span v-if="getPredictedOutcome(game.id) !== undefined" 
                      class="px-1.5 py-0.5 rounded text-[8px] font-black uppercase ml-1"
                      :class="getPredictedOutcome(game.id)?.status === 'won' 
                        ? 'bg-green-950/50 text-green-400 border border-green-500/10' 
                        : (getPredictedOutcome(game.id)?.status === 'lost' 
                          ? 'bg-red-950/50 text-red-400 border border-red-500/10' 
                          : 'bg-blue-950/50 text-blue-400 border border-blue-500/10')">
                  {{ getPredictedOutcome(game.id)?.status === 'won' 
                    ? (locale === 'zh-TW' ? '獲勝' : 'Won') 
                    : (getPredictedOutcome(game.id)?.status === 'lost' 
                      ? (locale === 'zh-TW' ? '失敗' : 'Lost') 
                      : (locale === 'zh-TW' ? '預測中' : 'Pending')) }}
                </span>
              </span>
              <div class="flex gap-1.5">
                <button 
                  @click="handlePredict(game, 'NBA', 'away')"
                  :disabled="getPredictedOutcome(game.id) !== undefined || getLiveStatus(game, 'NBA').isFinal || getLiveStatus(game, 'NBA').isLive || new Date(game.commence_time).getTime() < Date.now()"
                  class="px-2.5 py-1 rounded text-[9px] font-black transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed uppercase"
                  :class="getPredictedOutcome(game.id)?.predicted_outcome === 'away' 
                    ? 'bg-blue-600 text-white border border-blue-500 shadow-md shadow-blue-500/20' 
                    : (getPredictedOutcome(game.id) !== undefined 
                      ? 'bg-slate-900/40 text-slate-600 border border-slate-900/60' 
                      : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800')"
                >
                  {{ game.away_team.split(' ').slice(-1)[0] }}
                </button>
                <button 
                  @click="handlePredict(game, 'NBA', 'home')"
                  :disabled="getPredictedOutcome(game.id) !== undefined || getLiveStatus(game, 'NBA').isFinal || getLiveStatus(game, 'NBA').isLive || new Date(game.commence_time).getTime() < Date.now()"
                  class="px-2.5 py-1 rounded text-[9px] font-black transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed uppercase"
                  :class="getPredictedOutcome(game.id)?.predicted_outcome === 'home' 
                    ? 'bg-blue-600 text-white border border-blue-500 shadow-md shadow-blue-500/20' 
                    : (getPredictedOutcome(game.id) !== undefined 
                      ? 'bg-slate-900/40 text-slate-600 border border-slate-900/60' 
                      : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800')"
                >
                  {{ game.home_team.split(' ').slice(-1)[0] }}
                </button>
              </div>
            </div>
          </div>

        </div>
        </div>
      </template>

      <!-- ===== Predictions Tab ===== -->
      <template v-if="activeLeague === '預測'">
        <!-- Stats Header Card -->
        <div class="mt-4 bg-gradient-to-br from-[#111827] to-[#070b14] border border-blue-500/10 rounded-2xl p-4 shadow-xl mb-4">
          <div class="flex justify-between items-center mb-3">
            <h2 class="text-sm font-black text-slate-400 tracking-widest uppercase">🔮 {{ locale === 'zh-TW' ? '我的預測數據' : 'My Prediction Stats' }}</h2>
            <span class="text-[9px] font-mono text-slate-500 bg-slate-800/50 px-2 py-0.5 rounded border border-slate-800 uppercase">Daily Limit: 3</span>
          </div>

          <div class="grid grid-cols-3 gap-2 text-center">
            <div class="bg-blue-950/20 border border-blue-900/10 rounded-xl py-3">
              <div class="text-[9px] text-slate-500 font-bold uppercase tracking-wider mb-0.5">{{ locale === 'zh-TW' ? '今日剩餘額度' : 'Today Remaining' }}</div>
              <div class="text-sm md:text-lg font-black text-blue-400 font-mono">{{ sportsPredictionsStore.predictionsRemainingToday }}</div>
            </div>
            <div class="bg-blue-950/20 border border-blue-900/10 rounded-xl py-3">
              <div class="text-[9px] text-slate-500 font-bold uppercase tracking-wider mb-0.5">{{ locale === 'zh-TW' ? '累積勝率' : 'Win Rate' }}</div>
              <div class="text-sm md:text-lg font-black text-green-400 font-mono">{{ sportsPredictionsStore.winRate }}</div>
            </div>
            <div class="bg-blue-950/20 border border-blue-900/10 rounded-xl py-3">
              <div class="text-[9px] text-slate-500 font-bold uppercase tracking-wider mb-0.5">{{ locale === 'zh-TW' ? '預測總場次' : 'Total Predicted' }}</div>
              <div class="text-sm md:text-lg font-black text-slate-200 font-mono">{{ sportsPredictionsStore.predictions.length }}</div>
            </div>
          </div>
        </div>

        <!-- Predictions History List -->
        <div class="space-y-3">
          <h3 class="text-xs font-black text-slate-400 tracking-widest uppercase mb-1">📋 {{ locale === 'zh-TW' ? '歷史預測記錄' : 'Prediction History' }}</h3>
          
          <div v-if="!authStore.chatSession" class="flex flex-col items-center justify-center p-8 bg-[#0a0f1c]/50 border border-slate-800/60 rounded-2xl text-center">
            <div class="w-12 h-12 rounded-full bg-blue-500/10 flex items-center justify-center text-blue-400 mb-4 animate-pulse">
              <svg xmlns="http://www.w3.org/2000/svg" class="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
              </svg>
            </div>
            <p class="text-slate-300 font-bold text-xs mb-2">{{ locale === 'zh-TW' ? '請先登入帳號' : 'Please Sign In' }}</p>
            <p class="text-slate-500 text-[10px] mb-4 max-w-[240px] leading-relaxed">{{ locale === 'zh-TW' ? '登入會員後即可參與每日模擬預測遊戲，記錄您的勝率！' : 'Sign in to access daily predictions and track your success rate!' }}</p>
            <button @click="goToLogin" class="bg-blue-600 hover:bg-blue-500 text-white font-bold py-2 px-6 rounded-lg text-xs transition-colors cursor-pointer">{{ locale === 'zh-TW' ? '前往登入' : 'Go to Login' }}</button>
          </div>

          <div v-else-if="sportsPredictionsStore.predictions.length === 0" class="py-8 flex flex-col items-center gap-2 bg-[#0a0f1c]/50 rounded-2xl border border-slate-800 text-center">
            <span class="text-3xl">🔮</span>
            <p class="text-slate-500 font-bold text-sm">{{ locale === 'zh-TW' ? '目前無預測記錄' : 'No predictions yet' }}</p>
            <p class="text-slate-600 text-xs">{{ locale === 'zh-TW' ? '快去球賽列表預測今天的比賽吧！' : 'Go predict today\'s games!' }}</p>
          </div>

          <div v-else class="space-y-2.5">
            <div v-for="pred in sportsPredictionsStore.predictions" :key="pred.id"
              class="bg-[#0a0f1c] border border-slate-800/80 rounded-2xl p-4 flex flex-col md:flex-row justify-between items-start md:items-center gap-3">
              <div>
                <div class="flex flex-wrap items-center gap-2 mb-1">
                  <span class="text-[10px] text-slate-500 font-mono bg-slate-800 px-1.5 py-0.5 rounded border border-slate-700 font-bold">{{ pred.sport_type }}</span>
                  <span class="text-[9px] text-slate-500 font-mono">
                    {{ locale === 'zh-TW' ? '預測時間' : 'Predicted' }}: {{ new Date(pred.created_at).toLocaleString() }}
                  </span>
                  <span class="text-[9px] text-amber-500/90 font-mono bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20 font-bold">
                    {{ locale === 'zh-TW' ? '開賽時間' : 'Start Time' }}: {{ new Date(pred.commence_time).toLocaleString() }}
                  </span>
                </div>
                <div class="text-xs font-bold text-slate-300">
                  {{ pred.away_team }} <span class="text-slate-600 font-normal">@</span> {{ pred.home_team }}
                </div>
                <div class="text-[10px] text-blue-400 font-bold mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span class="flex items-center gap-1">
                    <span>🎯 {{ locale === 'zh-TW' ? '預測勝出：' : 'Predicted Winner: ' }}</span>
                    <span class="text-white font-black">{{ pred.predicted_outcome === 'home' ? pred.home_team : pred.away_team }}</span>
                  </span>
                  <span v-if="getPredictionScore(pred)" class="text-slate-400 bg-slate-900 border border-slate-800 px-1.5 py-0.5 rounded text-[9px] font-mono font-bold flex items-center gap-1">
                    {{ locale === 'zh-TW' ? '比數：' : 'Score: ' }}
                    <span class="text-slate-300 font-black">{{ getPredictionScore(pred)?.away }} : {{ getPredictionScore(pred)?.home }}</span>
                  </span>
                </div>
              </div>

              <div class="flex items-center gap-3 self-end md:self-auto shrink-0">
                <span 
                  class="px-2.5 py-1 rounded-full text-[10px] font-black uppercase"
                  :class="pred.status === 'won' 
                    ? 'bg-green-500/10 text-green-400 border border-green-500/20' 
                    : (pred.status === 'lost' 
                      ? 'bg-red-500/10 text-red-400 border border-red-500/20' 
                      : 'bg-blue-500/10 text-blue-400 border border-blue-500/20')"
                >
                  {{ pred.status === 'won' 
                    ? (locale === 'zh-TW' ? '預測獲勝' : 'Won') 
                    : (pred.status === 'lost' 
                      ? (locale === 'zh-TW' ? '預測失敗' : 'Lost') 
                      : (locale === 'zh-TW' ? '預測中' : 'Pending')) }}
                </span>

                <button 
                  @click.stop="triggerDeletePrediction(pred)"
                  class="p-1 rounded bg-red-950/20 hover:bg-red-900/40 border border-red-500/10 hover:border-red-500/30 text-red-400 transition-colors cursor-pointer"
                  :title="locale === 'zh-TW' ? '刪除預測紀錄' : 'Delete Prediction'"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                </button>
              </div>
            </div>
          </div>
        </div>
      </template>

    <!-- Prediction Delete Confirmation Modal -->
    <transition name="fade">
      <div v-if="predictionToDelete !== null" class="fixed inset-0 z-[200] flex items-center justify-center px-4 bg-black/60 backdrop-blur-sm">
        <div class="bg-[#111827] border border-red-900/50 rounded-xl p-6 w-full max-w-sm shadow-2xl text-center">
          <div class="w-12 h-12 rounded-full bg-red-500/10 flex items-center justify-center mx-auto mb-4">
            <svg xmlns="http://www.w3.org/2000/svg" class="h-6 w-6 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
          </div>
          <h3 class="text-lg font-bold text-white mb-2">{{ locale === 'zh-TW' ? '確認刪除預測？' : 'Confirm Delete Prediction?' }}</h3>
          <p class="text-xs text-slate-400 mb-6">
            {{ locale === 'zh-TW' ? '您確定要刪除此筆預測紀錄嗎？刪除後將會還原您今日的預測額度。' : 'Are you sure you want to delete this prediction? Deleting will restore your daily prediction quota.' }}
            <br />
            <span class="text-white font-bold block mt-2">{{ predictionToDelete.away_team }} @ {{ predictionToDelete.home_team }}</span>
          </p>
          <div class="flex gap-3">
            <button @click="predictionToDelete = null" class="flex-1 py-2.5 rounded bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white transition-colors text-sm font-bold cursor-pointer">
              {{ locale === 'zh-TW' ? '取消' : 'Cancel' }}
            </button>
            <button @click="confirmDeletePrediction" class="flex-1 py-2.5 rounded bg-red-600 text-white hover:bg-red-500 transition-colors text-sm font-bold cursor-pointer">
              {{ locale === 'zh-TW' ? '確認刪除' : 'Confirm' }}
            </button>
          </div>
        </div>
      </div>
    </transition>
    </div>
  </div>
</template>

<style scoped>
.scrollbar-hide::-webkit-scrollbar { display: none; }
.scrollbar-hide { -ms-overflow-style: none; scrollbar-width: none; }

@keyframes neon-glow {
  0%, 100% {
    color: #fbbf24;
    opacity: 1;
  }
  50% {
    color: #f59e0b;
    opacity: 0.85;
  }
}
.neon-blink {
  animation: neon-glow 3s infinite alternate;
  font-weight: 800;
  letter-spacing: 0.02em;
}
</style>
