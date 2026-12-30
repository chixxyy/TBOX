import { globalNews } from '../stores'

export interface AIAnalysisResult {
  score: number
  bull: string[]
  bear: string[]
  summary: string
}

export async function analyzeAsset(
  symbol: string,
  currentPrice: number,
  marketType: 'crypto' | 'stock' = 'crypto'
): Promise<AIAnalysisResult> {
  const headlines = globalNews.value.slice(0, 10).map(n => n.headline)

  try {
    const response = await fetch('/api/ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol, currentPrice, marketType, headlines })
    })

    if (!response.ok) {
      const errJson: any = await response.json().catch(() => ({}))
      const msg = errJson.error || `AI API error: ${response.status}`
      if (response.status === 429) {
        throw new Error('呼叫過於頻繁，已達免費額度上限，請稍後再試！')
      }
      if (response.status === 503) {
        throw new Error('Google AI 伺服器目前負載過高，請稍後再試！')
      }
      throw new Error(msg)
    }

    return (await response.json()) as AIAnalysisResult
  } catch (error: any) {
    console.error('AI Analysis failed:', error)
    throw new Error(error?.message || 'AI 分析暫時遇到網路錯誤，請稍後再試！')
  }
}
