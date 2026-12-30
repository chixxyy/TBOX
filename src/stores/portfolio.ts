import { ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { useStorage, useThrottleFn } from '@vueuse/core'
import { supabase, callTradeApi } from '../services/supabase'
import { useMarketStore } from './market'
import { useToastStore } from './toast'
import { useAuthStore } from './auth'

interface PortfolioItem {
  id: string
  symbol: string
  amount: number
  entryPrice: number
}

interface PendingOrder {
  id: string
  symbol: string
  type: 'buy' | 'sell'
  amount: number
  limitPrice: number
  createdAt: number
}

interface PriceAlert {
  id: string
  symbol: string
  targetPrice: number
  condition: 'above' | 'below'
  triggered: boolean
}

export const usePortfolioStore = defineStore('portfolio', () => {
  const portfolio = ref<PortfolioItem[]>([])
  const priceAlerts = ref<PriceAlert[]>([])
  const alertThresholds = useStorage<Record<string, number[]>>('tbox-portfolio-alerts-triggered', {})

  const marketStore = useMarketStore()
  const toastStore = useToastStore()

  const fetchPortfolio = async (userId: string) => {
    const { data, error } = await supabase
      .from('portfolio')
      .select('*')
      .eq('user_id', userId)

    if (!error && data) {
      portfolio.value = data.map((item: any) => ({
        id: item.id,
        symbol: item.symbol,
        amount: Number(item.amount),
        entryPrice: Number(item.entry_price)
      }))
    }
  }

  const addToPortfolio = async (userId: string, symbol: string, amount: number, entryPrice: number) => {
    const { data, error } = await supabase.from('portfolio').insert({
      user_id: userId,
      symbol: symbol.toUpperCase(),
      amount,
      entry_price: entryPrice
    }).select().single()

    if (!error && data) {
      portfolio.value.push({
        id: data.id,
        symbol: data.symbol,
        amount: Number(data.amount),
        entryPrice: Number(data.entry_price)
      })
    }
  }

  const updatePortfolioItem = async (id: string, amount: number, entryPrice: number) => {
    const { error } = await supabase
      .from('portfolio')
      .update({
        amount: Number(amount),
        entry_price: Number(entryPrice)
      })
      .eq('id', id)

    if (!error) {
      const item = portfolio.value.find(i => i.id === id)
      if (item) {
        item.amount = Number(amount)
        item.entryPrice = Number(entryPrice)
      }
    }
    return !error
  }

  const removeFromPortfolio = async (id: string) => {
    const { error } = await supabase.from('portfolio').delete().eq('id', id)
    if (!error) {
      portfolio.value = portfolio.value.filter((item: PortfolioItem) => item.id !== id)
      if (alertThresholds.value) delete alertThresholds.value[id]
    }
  }

  const checkPortfolioAlerts = () => {
    const alerts = alertThresholds.value
    if (!alerts) return

    portfolio.value.forEach((item: PortfolioItem) => {
      const market = marketStore.marketPrices[item.symbol]
      if (!market || market.rawPrice === 0) return

      const change = (market.rawPrice / item.entryPrice - 1) * 100
      const absChange = Math.abs(change)

      const thresholds = [20, 10, 5]
      if (!alerts[item.id]) {
        alerts[item.id] = []
      }

      const currentItemAlerts = alerts[item.id]
      if (!currentItemAlerts) return

      for (const t of thresholds) {
        if (absChange >= t && !currentItemAlerts.includes(t)) {
          const type = change >= 0 ? '上漲' : '下跌'
          const isMajor = t === 20
          const titlePrefix = isMajor ? '🚨 [重大異動] ' : ''

          toastStore.showToast(
            `${titlePrefix}資產異動提醒: ${item.symbol}`,
            `持倉 ${item.symbol} 已${type} ${t}%！目前回報: ${change.toFixed(2)}%`
          )
          currentItemAlerts.push(t)
          alertThresholds.value = { ...alerts }
          break
        }
      }
    })
  }

  const addPriceAlert = async (userId: string, symbol: string, targetPrice: number, condition: 'above' | 'below') => {
    const { data, error } = await supabase.from('price_alerts').insert({
      user_id: userId,
      symbol: symbol.toUpperCase(),
      target_price: targetPrice,
      condition,
      triggered: false
    }).select().single()

    if (!error && data) {
      priceAlerts.value.push({
        id: data.id,
        symbol: data.symbol,
        targetPrice: Number(data.target_price),
        condition: data.condition as 'above' | 'below',
        triggered: data.triggered
      })
    }
  }

  const fetchPriceAlerts = async (userId: string) => {
    const { data: alerts, error } = await supabase
      .from('price_alerts')
      .select('*')
      .eq('user_id', userId)

    if (error) {
      console.error('Error fetching price alerts:', error)
      return
    }

    if (alerts) {
      priceAlerts.value = alerts.map((a: any) => ({
        id: a.id,
        symbol: a.symbol,
        targetPrice: Number(a.target_price),
        condition: a.condition as 'above' | 'below',
        triggered: a.triggered
      }))
    }
  }

  const removePriceAlert = async (id: string) => {
    const { error } = await supabase.from('price_alerts').delete().eq('id', id)
    if (!error) {
      priceAlerts.value = priceAlerts.value.filter((a: PriceAlert) => a.id !== id)
    }
  }

  const updatePriceAlertTriggered = async (id: string) => {
    await supabase.from('price_alerts').update({ triggered: true }).eq('id', id)
    const alert = priceAlerts.value.find((a: PriceAlert) => a.id === id)
    if (alert) alert.triggered = true
  }

  // Load and save virtual trading data scoped by user ID
  const currentUserId = ref('GUEST')
  const virtualCash = ref(100000)
  const virtualPortfolio = ref<PortfolioItem[]>([])
  const virtualPendingOrders = ref<PendingOrder[]>([])

  const loadSupabaseVirtualData = async (userId: string) => {
    // 1. Fetch or initialize Cash
    const { data: cashData, error: cashErr } = await supabase
      .from('virtual_accounts')
      .select('cash')
      .eq('user_id', userId)
      .maybeSingle()

    if (!cashErr) {
      virtualCash.value = cashData ? Number(cashData.cash) : 100000
    }

    // 2. Fetch Portfolio Holdings
    const { data: portData, error: portErr } = await supabase
      .from('virtual_portfolio')
      .select('*')
      .eq('user_id', userId)

    if (!portErr && portData) {
      virtualPortfolio.value = portData.map((item: any) => ({
        id: item.id,
        symbol: item.symbol,
        amount: Number(item.amount),
        entryPrice: Number(item.entry_price)
      }))
    }

    // 3. Fetch Pending Orders
    const { data: orderData, error: orderErr } = await supabase
      .from('virtual_pending_orders')
      .select('*')
      .eq('user_id', userId)

    if (!orderErr && orderData) {
      virtualPendingOrders.value = orderData.map((item: any) => ({
        id: item.id,
        symbol: item.symbol,
        type: item.type as 'buy' | 'sell',
        amount: Number(item.amount),
        limitPrice: Number(item.limit_price),
        createdAt: new Date(item.created_at).getTime()
      }))
    }
  }

  // Watch user ID changes dynamically to scope Supabase
  watch(() => {
    try {
      const authStore = useAuthStore()
      return authStore.chatSession?.user?.id || null
    } catch {
      return null
    }
  }, (newId) => {
    if (newId) {
      currentUserId.value = newId
      loadSupabaseVirtualData(newId)
    } else {
      currentUserId.value = 'GUEST'
      virtualCash.value = 100000
      virtualPortfolio.value = []
      virtualPendingOrders.value = []
    }
  }, { immediate: true })

  const syncHoldingState = (symbol: string, holding: PortfolioItem | null) => {
    const upperSymbol = symbol.toUpperCase()
    const idx = virtualPortfolio.value.findIndex(item => item.symbol === upperSymbol)
    if (!holding) {
      if (idx !== -1) virtualPortfolio.value.splice(idx, 1)
      return
    }
    if (idx !== -1) {
      virtualPortfolio.value[idx] = holding
    } else {
      virtualPortfolio.value.push(holding)
    }
  }

  const creditLocalHolding = (symbol: string, amount: number, price: number) => {
    const upperSymbol = symbol.toUpperCase()
    const existing = virtualPortfolio.value.find(item => item.symbol === upperSymbol)
    if (existing) {
      const totalAmount = existing.amount + amount
      existing.entryPrice = (existing.entryPrice * existing.amount + price * amount) / totalAmount
      existing.amount = totalAmount
    } else {
      virtualPortfolio.value.push({
        id: Math.random().toString(36).substring(2, 11),
        symbol: upperSymbol,
        amount,
        entryPrice: price
      })
    }
  }

  const debitLocalHolding = (symbol: string, amount: number) => {
    const upperSymbol = symbol.toUpperCase()
    const existing = virtualPortfolio.value.find(item => item.symbol === upperSymbol)
    if (!existing) return
    if (existing.amount <= amount + 1e-9) {
      virtualPortfolio.value = virtualPortfolio.value.filter(item => item.symbol !== upperSymbol)
    } else {
      existing.amount -= amount
    }
  }

  // Track orders currently being processed to prevent double-fill race conditions
  const processingOrderIds = new Set<string>()
  let isCheckingOrders = false

  // Check pending orders and portfolio alerts when prices update
  const checkPendingOrders = async () => {
    if (isCheckingOrders || virtualPendingOrders.value.length === 0) return
    isCheckingOrders = true

    try {
      const ordersSnapshot = [...virtualPendingOrders.value]
      const triggeredIds = new Set<string>()

      for (const order of ordersSnapshot) {
        if (processingOrderIds.has(order.id)) continue

        const market = marketStore.marketPrices[order.symbol]
        if (!market || market.rawPrice === 0) continue

        const currentPriceVal = market.rawPrice
        const isBuyFill = order.type === 'buy' && currentPriceVal <= order.limitPrice
        const isSellFill = order.type === 'sell' && currentPriceVal >= order.limitPrice
        if (!isBuyFill && !isSellFill) continue

        processingOrderIds.add(order.id)
        try {
          if (currentUserId.value !== 'GUEST') {
            const res = await callTradeApi<{ orderId: string; cash?: number; holding?: PortfolioItem | null }>(
              'fill-order',
              { orderId: order.id }
            )
            if (res.error) continue
            if (!res.fallback && res.data) {
              if (res.data.cash !== undefined) virtualCash.value = Number(res.data.cash)
              if (res.data.holding !== undefined) syncHoldingState(order.symbol, res.data.holding)
            } else {
              if (isBuyFill) creditLocalHolding(order.symbol, order.amount, order.limitPrice)
              else virtualCash.value += order.amount * order.limitPrice
            }
          } else {
            if (isBuyFill) creditLocalHolding(order.symbol, order.amount, order.limitPrice)
            else virtualCash.value += order.amount * order.limitPrice
          }

          triggeredIds.add(order.id)
          toastStore.showToast(
            isBuyFill ? '限價買入成功' : '限價賣出成功',
            `已以價格 $${order.limitPrice} ${isBuyFill ? '買入' : '賣出'} ${order.amount} 單位 ${order.symbol}`
          )
        } finally {
          processingOrderIds.delete(order.id)
        }
      }

      if (triggeredIds.size > 0) {
        virtualPendingOrders.value = virtualPendingOrders.value.filter(o => !triggeredIds.has(o.id))
      }
    } finally {
      isCheckingOrders = false
    }
  }

  // Throttled check to avoid hammering on every 100ms WebSocket tick
  const throttledPriceCheck = useThrottleFn(() => {
    checkPortfolioAlerts()
    checkPendingOrders()
  }, 500, true)

  // Watch only prices of symbols actually held or in pending orders (avoid deep-watching entire marketPrices)
  watch(
    () => {
      if (portfolio.value.length === 0 && virtualPendingOrders.value.length === 0) return ''
      const symbols = new Set<string>()
      for (const p of portfolio.value) symbols.add(p.symbol)
      for (const o of virtualPendingOrders.value) symbols.add(o.symbol)
      let sig = ''
      for (const sym of symbols) {
        sig += `${sym}:${marketStore.marketPrices[sym]?.rawPrice ?? 0}|`
      }
      return sig
    },
    (sig) => {
      if (sig) throttledPriceCheck()
    }
  )

  const buyVirtualAsset = async (symbol: string, amount: number, price: number) => {
    const cost = amount * price
    if (cost > virtualCash.value) {
      toastStore.showToast('交易失敗', '虛擬資金不足')
      return false
    }

    const upperSymbol = symbol.toUpperCase()

    if (currentUserId.value !== 'GUEST') {
      const res = await callTradeApi<{ cash: number; holding: PortfolioItem }>('buy', {
        symbol: upperSymbol,
        amount,
        price
      })
      if (res.error) {
        toastStore.showToast('交易失敗', res.error)
        return false
      }
      if (!res.fallback && res.data) {
        virtualCash.value = Number(res.data.cash)
        syncHoldingState(upperSymbol, res.data.holding)
        toastStore.showToast('交易成功', `已買入 ${amount} 單位 ${upperSymbol}`)
        return true
      }
    }

    virtualCash.value -= cost
    creditLocalHolding(upperSymbol, amount, price)
    toastStore.showToast('交易成功', `已買入 ${amount} 單位 ${upperSymbol}`)
    return true
  }

  const sellVirtualAsset = async (symbol: string, amount: number, price: number) => {
    const upperSymbol = symbol.toUpperCase()
    const existing = virtualPortfolio.value.find(item => item.symbol === upperSymbol)
    if (!existing) {
      toastStore.showToast('交易失敗', `未持有 ${upperSymbol}`)
      return false
    }
    if (existing.amount < amount) {
      toastStore.showToast('交易失敗', `持有數量不足，目前持有: ${existing.amount}`)
      return false
    }

    if (currentUserId.value !== 'GUEST') {
      const res = await callTradeApi<{ cash: number; holding: PortfolioItem | null }>('sell', {
        symbol: upperSymbol,
        amount,
        price
      })
      if (res.error) {
        toastStore.showToast('交易失敗', res.error)
        return false
      }
      if (!res.fallback && res.data) {
        virtualCash.value = Number(res.data.cash)
        syncHoldingState(upperSymbol, res.data.holding)
        toastStore.showToast('交易成功', `已賣出 ${amount} 單位 ${upperSymbol}`)
        return true
      }
    }

    virtualCash.value += amount * price
    debitLocalHolding(upperSymbol, amount)
    toastStore.showToast('交易成功', `已賣出 ${amount} 單位 ${upperSymbol}`)
    return true
  }

  const placeLimitOrder = async (symbol: string, type: 'buy' | 'sell', amount: number, limitPrice: number) => {
    const upperSymbol = symbol.toUpperCase()
    if (type === 'buy' && amount * limitPrice > virtualCash.value) {
      toastStore.showToast('限價單委託失敗', '虛擬資金不足')
      return false
    }
    if (type === 'sell') {
      const existing = virtualPortfolio.value.find(item => item.symbol === upperSymbol)
      if (!existing || existing.amount < amount) {
        toastStore.showToast('限價單委託失敗', `持股不足，目前持有: ${existing ? existing.amount : 0}`)
        return false
      }
    }

    if (currentUserId.value !== 'GUEST') {
      const res = await callTradeApi<{ cash?: number; holding?: PortfolioItem | null; order: PendingOrder }>(
        'limit-order',
        { symbol: upperSymbol, type, amount, limitPrice }
      )
      if (res.error) {
        toastStore.showToast('限價單委託失敗', res.error)
        return false
      }
      if (!res.fallback && res.data) {
        if (res.data.cash !== undefined) virtualCash.value = Number(res.data.cash)
        if (res.data.holding !== undefined) syncHoldingState(upperSymbol, res.data.holding)
        virtualPendingOrders.value.push(res.data.order)
        toastStore.showToast('限價單已委託', `已委託以價格 $${limitPrice} ${type === 'buy' ? '買入' : '賣出'} ${amount} 單位 ${upperSymbol}`)
        return true
      }
    }

    if (type === 'buy') {
      virtualCash.value -= amount * limitPrice
    } else {
      debitLocalHolding(upperSymbol, amount)
    }
    virtualPendingOrders.value.push({
      id: Math.random().toString(36).substring(2, 11),
      symbol: upperSymbol,
      type,
      amount,
      limitPrice,
      createdAt: Date.now()
    })

    toastStore.showToast('限價單已委託', `已委託以價格 $${limitPrice} ${type === 'buy' ? '買入' : '賣出'} ${amount} 單位 ${upperSymbol}`)
    return true
  }

  const cancelLimitOrder = async (orderId: string) => {
    const order = virtualPendingOrders.value.find(o => o.id === orderId)
    if (!order || processingOrderIds.has(orderId)) return false

    processingOrderIds.add(orderId)
    try {
      if (currentUserId.value !== 'GUEST') {
        const res = await callTradeApi<{ orderId: string; cash?: number; holding?: PortfolioItem | null }>(
          'cancel-order',
          { orderId }
        )
        if (res.error) {
          toastStore.showToast('撤單失敗', res.error)
          return false
        }
        if (!res.fallback && res.data) {
          if (res.data.cash !== undefined) virtualCash.value = Number(res.data.cash)
          if (res.data.holding !== undefined) syncHoldingState(order.symbol, res.data.holding)
          virtualPendingOrders.value = virtualPendingOrders.value.filter(o => o.id !== orderId)
          toastStore.showToast('已撤單', '限價單已取消，已退還鎖定資金/持股。')
          return true
        }
      }

      if (order.type === 'buy') {
        virtualCash.value += order.amount * order.limitPrice
      } else {
        creditLocalHolding(order.symbol, order.amount, order.limitPrice)
      }
      virtualPendingOrders.value = virtualPendingOrders.value.filter(o => o.id !== orderId)
      toastStore.showToast('已撤單', '限價單已取消，已退還鎖定資金/持股。')
      return true
    } finally {
      processingOrderIds.delete(orderId)
    }
  }

  const resetVirtualAccount = async () => {
    if (currentUserId.value !== 'GUEST') {
      const res = await callTradeApi<{ cash: number }>('reset')
      if (res.error) {
        toastStore.showToast('重置失敗', res.error)
        return
      }
    }

    virtualCash.value = 100000
    virtualPortfolio.value = []
    virtualPendingOrders.value = []
    toastStore.showToast('帳戶重置', '模擬帳戶已重置為 100,000 USD（持倉與未結委託已一併清空）。')
  }

  const clearVirtualData = () => {
    currentUserId.value = 'GUEST'
    virtualCash.value = 100000
    virtualPortfolio.value = []
    virtualPendingOrders.value = []
  }

  return {
    portfolio,
    priceAlerts,
    fetchPortfolio,
    addToPortfolio,
    updatePortfolioItem,
    removeFromPortfolio,
    addPriceAlert,
    fetchPriceAlerts,
    removePriceAlert,
    updatePriceAlertTriggered,
    virtualCash,
    virtualPortfolio,
    virtualPendingOrders,
    buyVirtualAsset,
    sellVirtualAsset,
    placeLimitOrder,
    cancelLimitOrder,
    resetVirtualAccount,
    loadSupabaseVirtualData,
    clearVirtualData
  }
})
