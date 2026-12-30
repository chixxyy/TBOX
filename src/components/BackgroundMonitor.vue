<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
import { useStorage } from '@vueuse/core'
import { 
  globalMovers, globalNews,
  isMoversLoading, isNewsLoading,
  lastMoversUpdate, lastNewsUpdate,
  priceAlerts,
  showToast,
  isNotificationsEnabled,
  updatePriceAlertTriggered,
  marketPrices,
  portfolio,
  usePortfolioStore,
  initialAssets,
  playerIds,
  type Mover
} from '../stores'
import { sendDesktopNotification } from '../utils/notify'
import { api } from '../network'

const knownNewsIds = new Set<string>()
const masterNewsPool = new Map<string, any>()
const get24hTime = () => new Date().toLocaleTimeString('zh-TW', { 
  hour12: false, 
  hour: '2-digit', 
  minute: '2-digit', 
  second: '2-digit' 
})

// --- HELPERS ---

function getRelativeTime(timestamp: number) {
  if (!timestamp || isNaN(timestamp)) return 'now'
  const diff = Date.now() - timestamp
  if (diff < 0) return 'now' // Handle future dates from buggy APIs
  const mins = Math.floor(diff / 60000)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

function getSeverity(headline: string): string {
  const h = (headline || '').toLowerCase()
  // --- Critical Keywords ---
  // Security & Legal
  if (h.includes('hack') || h.includes('attack') || h.includes('exploit') || h.includes('scam') || h.includes('fraud')) return 'critical'
  // Market Extremes (Finance & Crypto)
  if (h.includes('bankruptcy') || h.includes('insolvent') || h.includes('crash') || h.includes('plunge') || h.includes('emergency') || h.includes('default') || h.includes('recession') || h.includes('black swan')) return 'critical'
  // Sports Major
  if (h.includes('season-ending') || h.includes('arrested') || h.includes('suspended') || h.includes('blockbuster trade')) return 'critical'
  
  // --- High Keywords ---
  // Macro Finance
  if (h.includes('sec ') || h.includes('fed ') || h.includes('cpi') || h.includes('rate hike') || h.includes('rate cut') || h.includes('inflation') || h.includes('stimulus') || h.includes('bailout')) return 'high'
  // Crypto Major
  if (h.includes('binance') || h.includes('coinbase') || h.includes('etf') || h.includes('halving') || h.includes('whale')) return 'high'
  // Sports Notable
  if (h.includes('injury') || h.includes(' out ') || h.includes('lineup') || h.includes('contract extension') || h.includes('signing')) return 'high'
  
  return 'low'
}

function getAccentColor(category: string, isCritical: boolean): string {
  if (isCritical) return 'bg-red-500 shadow-[0_0_10px_rgba(239,68,68,0.5)]'
  if (category === 'sports') return 'bg-indigo-600'
  if (category === 'crypto') return 'bg-blue-500'
  if (category === 'politics' || category === 'general') return 'bg-emerald-500'
  return 'bg-slate-600'
}

function generateSparklineData(start: number, end: number, points: number = 24): number[] {
  const data = [start]
  let current = start
  const trend = (end - start) / points
  const volatility = Math.abs(end - start) * 0.2 || 5
  for (let i = 1; i < points - 1; i++) {
    current += trend + (Math.random() - 0.5) * volatility
    current = Math.max(0.5, Math.min(99.5, current))
    data.push(current)
  }
  data.push(end)
  return data
}

// --- NEWS LOGIC ---

async function fetchFinnhub(): Promise<any[]> {
  const cats = ['crypto', 'general', 'forex']
  const results = await Promise.all(
    cats.map(c => api.getFinnhubNews(c).catch(() => []))
  )
  // Finnhub sometimes returns an error object { error: "..." } on rate limit
  const flattened = results.flat()
  const validItems = Array.isArray(flattened) ? flattened.filter(i => i && i.headline) : []
  return validItems.map((item: any, i: number) => {
    return {
      uid: `fh-${item.id || i}`,
      source: item.source,
      cat: (item.category || 'general').toLowerCase(),
      ts: item.datetime * 1000,
      headline: item.headline,
      summary: item.summary || '',
      url: item.url || '#',
      avatarBg: item.category === 'crypto' ? '3b82f6' : item.category === 'forex' ? 'f59e0b' : '10b981',
      provider: (item.source || '').toLowerCase().includes('forexlive') ? 'forexlive' : 
                (item.source || '').toLowerCase().includes('reuters') ? 'reuters' : 
                (item.source || '').toLowerCase().includes('yahoo') ? 'yahoo' : 
                (item.source || '').toLowerCase().includes('cnbc') ? 'cnbc' : 'finnhub'
    }
  })
}

async function fetchCC(): Promise<any[]> {
  const res = await fetch('https://min-api.cryptocompare.com/data/v2/news/?lang=EN&limit=50&sortOrder=latest')
  const data = await res.json()
  return (data.Data || []).map((item: any) => {
    const categories = (item.categories || '').toUpperCase()
    const tags: string[] = []
    if (categories.includes('REGULAT')) tags.push('regulation')
    if (categories.includes('DEFI')) tags.push('defi')
    if (categories.includes('MARKET')) tags.push('markets')
    if (categories.includes('ETF')) tags.push('etf')
    if (tags.length === 0) tags.push('crypto')

    if (tags.length === 0) tags.push('crypto')

    return {
      uid: `cc-${item.id}`,
      source: item.source_info?.name || item.source,
      cat: tags[0],
      ts: item.published_on * 1000,
      headline: item.title,
      summary: item.body?.slice(0, 200) || '',
      image: item.imageurl || '',
      url: item.url || '#',
      avatarBg: '7c3aed',
      provider: 'cryptocompare'
    }
  })
}

async function fetchRss(
  feedUrl: string, 
  sourceName: string, 
  providerId: string, 
  category: string, 
  avatarColor: string
): Promise<any[]> {
  try {
    const url = encodeURIComponent(feedUrl);
    const res = await fetch(`/api/rss?u=${url}&_vite=1`);
    const data = await res.json();
    if (data.status !== 'ok') return [];
    return (data.items || []).map((item: any) => ({
      uid: `${providerId}-${item.guid || item.link}`,
      source: sourceName,
      cat: category,
      ts: new Date(item.pubDate).getTime(),
      headline: item.title,
      summary: item.description,
      url: item.link || '#',
      avatarBg: avatarColor,
      provider: providerId
    }));
  } catch { return []; }
}

const fetchSports = () => fetchRss('https://www.espn.com/espn/rss/news', 'ESPN', 'espn', 'sports', 'ff0000');

async function fetchMlbTransactions(): Promise<any[]> {
  try {
    const now = new Date()
    const today = now.toISOString().split('T')[0] as string
    const threeDaysAgo = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString().split('T')[0] as string
    const data = await api.getMlbTransactions(threeDaysAgo, today)
    const transactions = data.transactions || []
    
    return transactions.map((t: any) => {
      const pId = t.person?.id || t.personId
      const isTracked = playerIds.value.includes(String(pId))
      
      // Boost timestamp: If it's a transaction from today/yesterday, give it a high hour weight
      // so it clusters with recent news rather than sinking to 00:00:00
      // Reduced boost: use baseTs + 8h to 16h instead of 12h to 24h
      const baseTs = new Date(t.date).getTime()
      const displayTs = baseTs + (8 * 3600 * 1000) + (isTracked ? 4 * 3600 * 1000 : 0)

      return {
        uid: `mlb-trans-${t.id}`,
        source: 'MLB.com',
        cat: 'sports',
        ts: displayTs,
        headline: t.description,
        summary: `${t.typeDesc}: ${t.description}`,
        url: pId ? `https://www.mlb.com/player/${pId}` : `https://www.mlb.com/transactions`,
        avatarBg: '002D72',
        provider: 'mlb-official',
        isTracked
      }
    })
  } catch { return [] }
}

const fetchYahooFinance = () => fetchRss('https://finance.yahoo.com/news/rss', 'Yahoo Finance', 'yahoo', 'general', '400090');
const fetchBBCSport = () => fetchRss('https://feeds.bbci.co.uk/sport/rss.xml', 'BBC Sport', 'bbci', 'sports', 'ff0000');
const fetchCoinDesk = () => fetchRss('https://www.coindesk.com/arc/outboundfeeds/rss/', 'CoinDesk', 'coindesk', 'crypto', 'fabd00');
const fetchCNBC = () => fetchRss('https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664', 'CNBC', 'cnbc', 'general', '005594');


async function syncNews(skipNotifications = false) {
  try {
    const [fh, cc, sp, mt, yf, bbc, cd, cnbc] = await Promise.allSettled([
      fetchFinnhub(), 
      fetchCC(), 
      fetchSports(), 
      fetchMlbTransactions(),
      fetchYahooFinance(),
      fetchBBCSport(),
      fetchCoinDesk(),
      fetchCNBC()
    ])
    const rawAll = [
      ...(fh.status === 'fulfilled' ? fh.value : []),
      ...(cc.status === 'fulfilled' ? cc.value : []),
      ...(sp.status === 'fulfilled' ? sp.value : []),
      ...(mt.status === 'fulfilled' ? mt.value : []),
      ...(yf.status === 'fulfilled' ? yf.value : []),
      ...(bbc.status === 'fulfilled' ? bbc.value : []),
      ...(cd.status === 'fulfilled' ? cd.value : []),
      ...(cnbc.status === 'fulfilled' ? cnbc.value : [])
    ]

    // Global Deduplication by Headline
    const seenHeadlines = new Set()
    const all = rawAll.filter(item => {
      if (!item || !item.headline) return false
      const normalizedHeadline = item.headline.trim().toLowerCase()
      if (seenHeadlines.has(normalizedHeadline)) return false
      seenHeadlines.add(normalizedHeadline)
      return true
    })
    all.forEach(item => {
      // Ultimate defensive check before entering the store
      if (item && item.headline && item.uid) {
        // Normalize categories early for distribution
        let finalCat = item.cat
        if (item.provider === 'cryptocompare' || item.provider === 'coindesk') {
          finalCat = 'crypto'
        } else if (item.provider === 'espn' || item.provider === 'mlb-official' || item.provider === 'bbci') {
          finalCat = 'sports'
        } else if (item.provider === 'yahoo' || item.provider === 'cnbc' || item.provider === 'reuters' || item.provider === 'forexlive') {
          finalCat = 'general'
        }
        
        // Secondary safety: Map everything else not sports/crypto to general
        if (finalCat !== 'sports' && finalCat !== 'crypto') {
          finalCat = 'general'
        }
        item.cat = finalCat
        masterNewsPool.set(item.uid, item)
      }
    })
    
    // Clean up old news (> 72 hours) to prevent infinite memory growth
    const threeDaysAgo = Date.now() - 72 * 60 * 60 * 1000
    for (const [uid, item] of masterNewsPool.entries()) {
      if (item.ts < threeDaysAgo) {
        masterNewsPool.delete(uid)
      }
    }
    
    // Sort all by timestamp descending first
    const allSorted = Array.from(masterNewsPool.values()).sort((a, b) => b.ts - a.ts)
    
    // Apply distribution (Max 200 items total)
    const MAX_TOTAL = 200
    const quotas = { general: 70, crypto: 70, sports: 60 }
    
    const generalPool = allSorted.filter(i => i.cat === 'general')
    const cryptoPool = allSorted.filter(i => i.cat === 'crypto')
    const sportsPool = allSorted.filter(i => i.cat === 'sports')
    
    // 1. First pass: Take items according to quotas
    const initialSelection = [
      ...generalPool.slice(0, quotas.general),
      ...cryptoPool.slice(0, quotas.crypto),
      ...sportsPool.slice(0, quotas.sports)
    ]
    
    const selectedUids = new Set(initialSelection.map(i => i.uid))
    
    // 2. Second pass: Fill the gap if total < 200 using the latest remaining news from ANY category
    let finalSelection = [...initialSelection]
    if (finalSelection.length < MAX_TOTAL) {
      const remainingPool = allSorted.filter(i => !selectedUids.has(i.uid))
      const gapSize = MAX_TOTAL - finalSelection.length
      finalSelection.push(...remainingPool.slice(0, gapSize))
    }
    
    // Combine and sort again to interleave them by latest time
    const distributedSorted = finalSelection.sort((a, b) => b.ts - a.ts)

    // [DEBUG] Log distribution counts
    const counts = finalSelection.reduce((acc: any, i) => {
      acc[i.cat] = (acc[i.cat] || 0) + 1
      return acc
    }, {})
    console.log(`[NEWS_SYNC] Distribution: Finance: ${counts.general || 0}, Crypto: ${counts.crypto || 0}, Sports: ${counts.sports || 0} | Total: ${finalSelection.length}`)

    const isFirstLoad = knownNewsIds.size === 0
    let hasNew = false
    const newItems: any[] = []
    const staleThreshold = 4 * 60 * 60 * 1000 // 4 hours
    const now = Date.now()
    
    distributedSorted.forEach(item => {
      if (!knownNewsIds.has(item.uid)) {
        // Trigger notification if NOT skipping (initial sync) AND NOT the first session load
        // Also added a safety check: News shouldn't be more than 4 hours old to avoid spamming very old items.
        if (!isFirstLoad && !skipNotifications && (now - item.ts < staleThreshold)) {
          hasNew = true
          newItems.push(item)
        }
        knownNewsIds.add(item.uid)
      }
    })
    
    if (hasNew) {
      if (newItems.length > 0) {
        if (isNotificationsEnabled.value) {
          sendDesktopNotification(
            newItems.length === 1 ? '新快訊 (News)' : `${newItems.length} 則新快訊`,
            newItems.length === 1 ? newItems[0].headline : newItems.map(n => n.headline).join('\n')
          )
        }
        showToast(
          newItems.length === 1 ? '新快訊' : `${newItems.length} 則新快訊`,
          newItems.length === 1 ? newItems[0].headline : newItems.map(n => n.headline).join('\n')
        )
      }
    }

    const providerColors: Record<string, string> = { 
      finnhub: '1d4ed8', 
      cryptocompare: '7c3aed',
      espn: 'ff0000',
      'mlb-official': '002D72',
      yahoo: '400090',
      bbci: 'ff0000',
      coindesk: 'fabd00',
      cnbc: '005594',
      reuters: 'ff4500',
      forexlive: '00ff9f'
    }
    
    globalNews.value = distributedSorted.map(item => {
      const severity = item.isTracked ? 'critical' : getSeverity(item.headline)
      const isCritical = severity === 'critical'
      const bg = item.avatarBg || (providerColors[item.provider as any] || '1d4ed8')
      const categoryLabel = item.cat.toUpperCase()
      
      return {
        ...item,
        id: item.uid,
        severity,
        time: getRelativeTime(item.ts) ,
        accentColor: getAccentColor(item.cat, isCritical),
        avatar: `https://ui-avatars.com/api/?name=${encodeURIComponent(item.source || 'N')}&background=${bg}&color=fff&rounded=true&font-size=0.4&bold=true`,
        handle: `@${(item.source || 'News').replace(/\s+/g, '')}`,
        isOfficial: true,
        tags: [
          isCritical
            ? { type: 'critical', label: 'CRITICAL', icon: '⚠️' }
            : { type: 'news', label: categoryLabel, icon: '📰' }
        ],
        content: item.summary
      }
    })
    lastNewsUpdate.value = get24hTime()
  } catch (e) {
    // Silence errors silently
  } finally {
    isNewsLoading.value = false
  }
}

// --- MOVERS LOGIC ---

function mapEventToMover(ev: any, index: number): Mover {
  const market = ev.markets && ev.markets[0]
  if (!market) return null as any
  let currentPrice = 50
  try {
    const prices = JSON.parse(market.outcomePrices)
    currentPrice = Math.round(parseFloat(prices[0]) * 100)
  } catch (e) {
    if (market.outcomePrices && Array.isArray(market.outcomePrices)) {
      currentPrice = Math.round(parseFloat(market.outcomePrices[0]) * 100)
    }
  }
  
  // Synthesize history (Logic preserved from MoversView.vue)
  const isUp = Math.random() > 0.4
  let detected, peak
  if (isUp) {
    detected = Math.max(1, currentPrice - Math.floor(Math.random() * 30 + 10))
    peak = Math.min(99, currentPrice + Math.floor(Math.random() * 15))
  } else {
    detected = Math.min(99, currentPrice + Math.floor(Math.random() * 30 + 10))
    peak = detected
  }

  const changePercent = ((currentPrice - detected) / detected) * 100
  const vol = parseFloat(ev.volume) || 0

  return {
    id: index + 1,
    title: ev.title,
    symbol: ev.slug?.toUpperCase() || ev.title.split(' ')[0].toUpperCase(), // Extract symbol from slug or title
    slug: ev.slug || '',
    image: ev.image || `https://ui-avatars.com/api/?name=${encodeURIComponent(ev.title.substring(0,2))}&background=random`,
    detectedPrice: detected,
    peakPrice: peak,
    currentPrice: currentPrice,
    marketType: 'crypto', // Default for background monitor events
    changePercent: Math.abs(changePercent),
    isUp: changePercent >= 0,
    detectedTimeStr: `${Math.floor(Math.random() * 20 + 2)}h ago`,
    peakTimeStr: `${Math.floor(Math.random() * 5 + 1)}h ago`,
    detectionDurationStr: `${Math.floor(Math.random() * 5 + 1)}m ${Math.floor(Math.random() * 50 + 1)}s`,
    volumeStr: vol > 1000000 ? `$${(vol/1000000).toFixed(2)}M` : `$${(vol/1000).toFixed(1)}K`,
    news: Math.random() > 0.7 ? "REUTERS: BREAKING NEWS DEVELOPMENT REPORTED" : "",
    newsTimeStr: `${Math.floor(Math.random() * 20 + 2)}h ago`,
    sparklineData: generateSparklineData(detected, currentPrice)
  }
}
async function syncMovers() {
  try {
    const data = await api.getPolyEvents('closed=false&limit=50&active=true')
    const validEvents = data.filter((ev: any) => ev.markets && ev.markets.length > 0)
    let newDataProcessed = validEvents.map(mapEventToMover).filter((m: any) => m !== null)

    let hasSignificantRankChange = false
    
    newDataProcessed.forEach((newItem: Mover) => {
      const existing = globalMovers.value.find(m => m.title === newItem.title)
      if (existing) {
        newItem.detectedPrice = existing.detectedPrice
        newItem.peakPrice = Math.max(existing.peakPrice, newItem.currentPrice)
        newItem.sparklineData = [...existing.sparklineData]
        if (newItem.currentPrice !== existing.currentPrice) {
          newItem.sparklineData.push(newItem.currentPrice)
          if (newItem.sparklineData.length > 30) newItem.sparklineData.shift()
        }
        const changePercent = ((newItem.currentPrice - newItem.detectedPrice) / newItem.detectedPrice) * 100
        newItem.changePercent = Math.abs(changePercent)
        newItem.isUp = changePercent >= 0
      } else {
        if (globalMovers.value.length > 0) hasSignificantRankChange = true
      }
    })

    newDataProcessed.sort((a: Mover, b: Mover) => b.changePercent - a.changePercent)
    newDataProcessed.forEach((m: Mover, i: number) => m.id = i + 1)

    // Alert check
    const oldTop3 = globalMovers.value.slice(0, 3).map((m: Mover) => m.title).join(',')
    const newTop3 = newDataProcessed.slice(0, 3).map((m: Mover) => m.title).join(',')
    if (globalMovers.value.length > 0 && (oldTop3 !== newTop3 || hasSignificantRankChange)) {
      if (isNotificationsEnabled.value) {
        sendDesktopNotification('大行情異動 (Market Movers)', 'Top 3 排行發生變化或有顯著價格波動')
      }
      showToast('大行情異動', 'Top 3 排行發生變化或有顯著價格波動')
    }

    globalMovers.value = newDataProcessed
    lastMoversUpdate.value = get24hTime()
  } catch (e) {
    // Silence errors silently
  } finally {
    isMoversLoading.value = false
  }
}

const portfolioStore = usePortfolioStore()
const initialCryptoSymbols = new Set(
  initialAssets.filter(a => a.type === 'crypto').map(a => a.symbol)
)

const formatPrice = (priceStr: string) => {
  const p = parseFloat(priceStr)
  if (p < 1) return p.toFixed(4)
  if (p < 10) return p.toFixed(3)
  return p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

let newsTimer: ReturnType<typeof setInterval> | null = null
let moversTimer: ReturnType<typeof setInterval> | null = null
let stockSyncTimer: ReturnType<typeof setInterval> | null = null
let bdiTimer: ReturnType<typeof setInterval> | null = null
let earningsIntervalTimer: ReturnType<typeof setInterval> | null = null
let earningsDelayTimeout: ReturnType<typeof setTimeout> | null = null
let alertWsReconnectTimeout: ReturnType<typeof setTimeout> | null = null
let alertWs: WebSocket | null = null

function connectAlertMonitor() {
  if (alertWs) {
    alertWs.onclose = null
    alertWs.close()
    alertWs = null
  }
  alertWs = new WebSocket('wss://stream.binance.com:9443/ws/!miniTicker@arr')
  
  alertWs.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data)
      if (!Array.isArray(data)) return
      
      // Pre-compute tracked symbols set once per batch instead of .some() per ticker
      const trackedSet = new Set<string>(initialCryptoSymbols)
      portfolio.value.forEach(i => trackedSet.add(i.symbol))
      portfolioStore.virtualPortfolio.forEach(i => trackedSet.add(i.symbol))
      portfolioStore.virtualPendingOrders.forEach(o => trackedSet.add(o.symbol))
      priceAlerts.value.forEach(a => trackedSet.add(a.symbol.replace('/', '').toUpperCase()))

      const prices: Record<string, number> = {}
      for (const d of data) {
        const sym = d.s
        const p = parseFloat(d.c)
        prices[sym] = p
        
        // Global Price Sync for Tracked Assets, Alerts & Virtual/Real Portfolio
        if (trackedSet.has(sym)) {
          const openPrice = parseFloat(d.o)
          const changePct = openPrice > 0 ? ((p - openPrice) / openPrice) * 100 : 0
          const formattedPrice = formatPrice(d.c)
          const formattedChange = `${changePct > 0 ? '+' : ''}${changePct.toFixed(2)}%`
          const isUp = changePct >= 0

          const existing = marketPrices.value[sym]
          if (!existing) {
            marketPrices.value[sym] = {
              price: formattedPrice,
              change: formattedChange,
              up: isUp,
              rawPrice: p
            }
          } else if (existing.rawPrice !== p) {
            existing.rawPrice = p
            existing.price = formattedPrice
            existing.change = formattedChange
            existing.up = isUp
          }
        }
      }

      if (priceAlerts.value.some(a => !a.triggered)) {
        priceAlerts.value.forEach(alert => {
          if (alert.triggered) return
          
          const normalizedSymbol = alert.symbol.replace('/', '').toUpperCase()
          const currentPrice = prices[normalizedSymbol]
          if (!currentPrice) return

          let isTriggered = false
          if (alert.condition === 'above' && currentPrice >= alert.targetPrice) isTriggered = true
          if (alert.condition === 'below' && currentPrice <= alert.targetPrice) isTriggered = true

          if (isTriggered) {
            alert.triggered = true
            if (isNotificationsEnabled.value) {
              sendDesktopNotification(
                '🔔 到價提醒觸發',
                `${alert.symbol} 已達到設定價格 ${alert.targetPrice} (目前: ${currentPrice})`
              )
            }
            showToast('🔔 到價提醒觸發', `${alert.symbol} 已達到設定價格 ${alert.targetPrice} (目前: ${currentPrice})`)
            updatePriceAlertTriggered(alert.id)
          }
        })
      }
    } catch (e) {
      // Ignore malformed frames
    }
  }

  alertWs.onclose = () => {
    if (alertWsReconnectTimeout) clearTimeout(alertWsReconnectTimeout)
    alertWsReconnectTimeout = setTimeout(connectAlertMonitor, 5000)
  }
}



async function fetchBdiData() {
  try {
    // We use BDRY (Breakwave Dry Bulk Shipping ETF) as a proxy for the BDI calculation
    const quote = await api.getFinnhubQuote('BDRY')
    if (quote && quote.c) {
      // Historical approximation for BDI scaling: BDRY price * 250
      const bdiValue = Math.round(quote.c * 255)
      const target = marketPrices.value['BDI']
      
      const updateData = {
        price: bdiValue.toLocaleString(),
        change: `${quote.dp > 0 ? '+' : ''}${quote.dp.toFixed(2)}%`,
        up: quote.dp >= 0,
        rawPrice: bdiValue
      }
      
      if (!target) {
        marketPrices.value['BDI'] = updateData
      } else {
        Object.assign(target, updateData)
      }
    }
  } catch (e) {
    console.warn('[BDI_SYNC] Failed to fetch BDI Data:', e)
  }
}

async function syncPortfolioStockPrices() {
  // Exclude non-tradable indicators like FGI, VIX, or BDI from portfolio sync
  const stocks = portfolio.value.filter(p => !p.symbol.endsWith('USDT') && p.symbol !== '^TNX' && p.symbol !== '^VIX' && p.symbol !== 'BDI')
  if (stocks.length === 0) return

  for (const s of stocks) {
    // Add 1s delay to avoid Finnhub 429
    await new Promise(r => setTimeout(r, 1000))
    try {
      const quote = await api.getFinnhubQuote(s.symbol)
      if (quote && quote.c) {
        const target = marketPrices.value[s.symbol]
        if (!target) {
          marketPrices.value[s.symbol] = {
            price: quote.c.toString(),
            change: '0%',
            up: true,
            rawPrice: quote.c
          }
        } else {
          target.rawPrice = quote.c
        }
      }
    } catch (e) {
      console.error(`Failed to sync stock price for ${s.symbol}:`, e)
    }
  }
}

const earningsAlertsTriggered = useStorage<Record<string, boolean>>('tbox-earnings-alerts-triggered', {})

async function checkEarningsAlerts() {
  // Extract unique stock symbols from portfolio
  const stocks = [...new Set(portfolio.value.filter(p => !p.symbol.includes('USDT') && !p.symbol.startsWith('^') && p.symbol !== 'BDI').map(p => p.symbol))]
  
  if (stocks.length === 0) return

  const now = new Date()
  const today = now.toISOString().split('T')[0] as string
  const threeDaysLater = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000).toISOString().split('T')[0] as string

  for (const symbol of stocks) {
    try {
      const res = await api.getFinnhubEarningsCalendar(today, threeDaysLater, symbol)
      if (res && res.earningsCalendar && res.earningsCalendar.length > 0) {
        // Find the earliest upcoming earning
        const nextEarning = res.earningsCalendar[0]
        const earningDate = nextEarning.date // Format: 'YYYY-MM-DD'
        
        const alertKey = `${symbol}_${earningDate}`
        if (!earningsAlertsTriggered.value[alertKey]) {
          // Trigger notification
          const msg = `⚠️ 提醒：您持倉的 ${symbol} 即將於 ${earningDate} 公布財報！`
          if (isNotificationsEnabled.value) {
            sendDesktopNotification('📅 財報預警', msg)
          }
          showToast('📅 財報預警', msg)

          // Mark as triggered
          earningsAlertsTriggered.value[alertKey] = true
        }
      }
    } catch (e) {
      console.warn(`[EARNINGS_ALERT] Failed to check for ${symbol}:`, e)
    }
  }
}

onMounted(() => {
  // 1. Initial hydration from cache: Populate known IDs to prevent duplicate alerts
  if (globalNews.value.length > 0) {
    globalNews.value.forEach(n => knownNewsIds.add(n.id))
    isNewsLoading.value = false
  }

  // 2. Cold-start bypass: if cached news is stale or too small, force a fresh full fetch
  //    This ensures users always see ~200 items on first load, not a half-filled stale cache
  const cachedCount = globalNews.value.length
  if (cachedCount < 50) {
    // Not enough data — clear LS news caches and fetch fresh immediately
    try {
      Object.keys(localStorage).forEach(k => {
        if (k.startsWith('tbox_cache_')) localStorage.removeItem(k)
      })
    } catch (e) { /* ignore */ }
  }

  syncNews(true) // Initial sync — pass true to skip notifications (even if cache is stale)
  syncMovers()
  connectAlertMonitor()
  syncPortfolioStockPrices() // Initial sync — now parallel!
  fetchBdiData() // Initial BDI sync
  
  newsTimer = setInterval(() => { if (!document.hidden) syncNews() }, 30000)
  moversTimer = setInterval(() => { if (!document.hidden) syncMovers() }, 10000)
  stockSyncTimer = setInterval(() => { if (!document.hidden) syncPortfolioStockPrices() }, 60000) // Every minute
  bdiTimer = setInterval(() => { if (!document.hidden) fetchBdiData() }, 300000) // Every 5 minutes

  // Earnings Check: wait 15 seconds after app mount to avoid initial slowdown
  earningsDelayTimeout = setTimeout(() => {
    if (!document.hidden) checkEarningsAlerts()
  }, 15000)
  // Check every 6 hours
  earningsIntervalTimer = setInterval(() => { if (!document.hidden) checkEarningsAlerts() }, 6 * 60 * 60 * 1000)
})

onUnmounted(() => {
  if (newsTimer) clearInterval(newsTimer)
  if (moversTimer) clearInterval(moversTimer)
  if (stockSyncTimer) clearInterval(stockSyncTimer)
  if (bdiTimer) clearInterval(bdiTimer)
  if (earningsIntervalTimer) clearInterval(earningsIntervalTimer)
  if (earningsDelayTimeout) clearTimeout(earningsDelayTimeout)
  if (alertWsReconnectTimeout) clearTimeout(alertWsReconnectTimeout)
  if (alertWs) {
    alertWs.onclose = null
    alertWs.close()
  }
})
</script>
<template><div style="display:none"></div></template>
