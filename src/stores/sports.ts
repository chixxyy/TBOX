import { ref, shallowRef, computed } from 'vue'
import { defineStore } from 'pinia'

interface PlayerStats {
  id: string
  name: string
  team: string
  teamId: string
  headshot?: string
  hitting?: any
  pitching?: any
  loading: boolean
  error?: string
  activeStatType?: 'hitting' | 'pitching'
  roles: ('hitting' | 'pitching')[]
}

export const useSportsStore = defineStore('sports', () => {
  const playersById = shallowRef<Record<string, PlayerStats>>({})
  const playerIds = shallowRef<string[]>([])
  const trackedPlayers = computed(() => playerIds.value.map(id => playersById.value[id]).filter(Boolean) as PlayerStats[])

  // Global sports cache to prevent API waste on tab switching
  const mlbGames = shallowRef<any[]>([])
  const nbaGames = shallowRef<any[]>([])
  const mlbScores = shallowRef<any[]>([])
  const nbaScores = shallowRef<any[]>([])
  const mlbStandings = shallowRef<any[]>([])
  const nbaStandings = shallowRef<any[]>([])
  const isQuotaExceeded = ref(false)

  const lastOddsFetchTime = ref<number>(0)
  const lastScoresFetchTime = ref<number>(0)
  const lastStandingsFetchTime = ref<number>(0)

  // Resolve real player headshots via ESPN search API (MLB CDN currently serves generic silhouettes)
  const resolveEspnHeadshots = async (playersMap: Record<string, PlayerStats>) => {
    const HEADSHOT_CACHE_KEY = 'espn_mlb_headshots_v1'
    const HEADSHOT_TTL = 7 * 24 * 60 * 60 * 1000
    let headshotCache: Record<string, { url: string; ts: number }> = {}

    try {
      const raw = localStorage.getItem(HEADSHOT_CACHE_KEY)
      if (raw) headshotCache = JSON.parse(raw)
    } catch { /* ignore */ }

    const now = Date.now()
    const missingPlayers: PlayerStats[] = []

    for (const id of Object.keys(playersMap)) {
      const p = playersMap[id]
      if (!p) continue
      const cached = headshotCache[id]
      if (cached && now - cached.ts < HEADSHOT_TTL && cached.url) {
        p.headshot = cached.url
      } else if (!p.headshot) {
        missingPlayers.push(p)
      }
    }

    if (missingPlayers.length === 0) {
      playersById.value = { ...playersMap }
      return
    }

    // Apply any cached hits immediately
    playersById.value = { ...playersMap }

    const chunkSize = 8
    for (let i = 0; i < missingPlayers.length; i += chunkSize) {
      const chunk = missingPlayers.slice(i, i + chunkSize)
      await Promise.all(chunk.map(async (p) => {
        try {
          const res = await fetch(`https://site.web.api.espn.com/apis/common/v3/search?query=${encodeURIComponent(p.name)}&limit=3&type=player&sport=baseball`)
          const data = await res.json()
          const match = (data.items || []).find((item: any) => item.league === 'mlb' || item.sport === 'baseball')
          if (match?.id) {
            const url = `https://a.espncdn.com/combiner/i?img=/i/headshots/mlb/players/full/${match.id}.png&w=160&h=160&scale=crop`
            p.headshot = url
            headshotCache[p.id] = { url, ts: Date.now() }
          }
        } catch { /* fallback handled in template */ }
      }))
      playersById.value = { ...playersMap }
    }

    try {
      localStorage.setItem(HEADSHOT_CACHE_KEY, JSON.stringify(headshotCache))
    } catch { /* ignore */ }
  }

  const initTrackedPlayers = async (): Promise<boolean> => {
    if (playerIds.value.length > 0) {
      const needsHeadshots = playerIds.value.some(id => !playersById.value[id]?.headshot)
      if (needsHeadshots) resolveEspnHeadshots(playersById.value)
      return true;
    }
    
    try {
      const CACHE_KEY = 'mlb_players_with_stats_v3';
      const CACHE_TTL = 12 * 60 * 60 * 1000; // 12 hours
      const cachedStr = localStorage.getItem(CACHE_KEY);
      
      if (cachedStr) {
        const { byId, ids, timestamp } = JSON.parse(cachedStr);
        if (Date.now() - timestamp < CACHE_TTL && ids && ids.length > 0) {
          playersById.value = byId || {};
          playerIds.value = ids || [];
          resolveEspnHeadshots(playersById.value);
          return true; // Loaded from cache
        }
      }

      const currentYear = new Date().getFullYear();
      const res = await fetch(`https://statsapi.mlb.com/api/v1/stats/leaders?leaderCategories=homeRuns,battingAverage,runsBattedIn,onBasePlusSlugging,earnedRunAverage,strikeOuts,wins,saves&statGroup=hitting,pitching&season=${currentYear}&limit=200`);
      const data = await res.json();
      
      const playersMap = new Map<string, PlayerStats>();
      
      for (const category of data.leagueLeaders || []) {
        const isPitching = category.statGroup === 'pitching';
        const role = isPitching ? 'pitching' : 'hitting';
        
        for (const leader of category.leaders || []) {
          const pId = String(leader.person.id);
          const teamId = String(leader.team?.id || '');
          const teamName = leader.team?.name || 'Unknown';
          const shortTeamMap: Record<string, string> = {
            "Los Angeles Dodgers": "LAD", "New York Yankees": "NYY", "Philadelphia Phillies": "PHI",
            "Baltimore Orioles": "BAL", "Atlanta Braves": "ATL", "Houston Astros": "HOU",
            "Cleveland Guardians": "CLE", "Milwaukee Brewers": "MIL", "San Diego Padres": "SD",
            "Minnesota Twins": "MIN", "Kansas City Royals": "KC", "Boston Red Sox": "BOS",
            "Arizona Diamondbacks": "ARI", "Seattle Mariners": "SEA", "New York Mets": "NYM",
            "Texas Rangers": "TEX", "Tampa Bay Rays": "TB", "Cincinnati Reds": "CIN",
            "St. Louis Cardinals": "STL", "Chicago Cubs": "CHC", "San Francisco Giants": "SF",
            "Detroit Tigers": "DET", "Pittsburgh Pirates": "PIT", "Washington Nationals": "WSH",
            "Toronto Blue Jays": "TOR", "Los Angeles Angels": "LAA", "Oakland Athletics": "OAK", "Athletics": "OAK",
            "Miami Marlins": "MIA", "Colorado Rockies": "COL", "Chicago White Sox": "CHW"
          };
          const displayTeam = shortTeamMap[teamName] || teamName;

          if (!playersMap.has(pId)) {
            playersMap.set(pId, {
              id: pId,
              name: leader.person.fullName,
              team: displayTeam,
              teamId: teamId,
              loading: false,
              activeStatType: role,
              roles: [role]
            });
          } else {
            const existing = playersMap.get(pId)!;
            if (!existing.roles.includes(role)) {
              existing.roles.push(role);
              if (existing.roles.includes('hitting') && existing.roles.includes('pitching')) {
                existing.activeStatType = 'hitting';
              }
            }
          }
        }
      }
      
      const teamGroups: Record<string, PlayerStats[]> = {};
      for (const player of playersMap.values()) {
        if (!teamGroups[player.teamId]) {
          teamGroups[player.teamId] = [];
        }
        teamGroups[player.teamId]!.push(player);
      }
      
      const newPlayersById: Record<string, PlayerStats> = {};
      const newPlayerIds: string[] = [];
      
      for (const tId in teamGroups) {
        const top10 = (teamGroups[tId] || []).slice(0, 10);
        top10.forEach(p => {
          newPlayersById[p.id] = p;
          newPlayerIds.push(p.id);
        });
      }
      
      playersById.value = newPlayersById;
      playerIds.value = newPlayerIds;
      resolveEspnHeadshots(newPlayersById);
      return false; // Indicates stats need to be fetched
    } catch (error) {
      console.error('Failed to init tracked players:', error);
      return false;
    }
  }

  return {
    playersById,
    playerIds,
    trackedPlayers,
    initTrackedPlayers,
    mlbGames,
    nbaGames,
    mlbScores,
    nbaScores,
    mlbStandings,
    nbaStandings,
    isQuotaExceeded,
    lastOddsFetchTime,
    lastScoresFetchTime,
    lastStandingsFetchTime
  }
})
