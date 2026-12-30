import { type Env } from '../_shared/auth'

export const onRequestPost = async (ctx: { request: Request; env: Env }) => {
  const apiKey = ctx.env.GEMINI_API_KEY || ctx.env.VITE_GEMINI_API_KEY
  if (!apiKey) {
    return Response.json({ error: 'GEMINI_API_KEY is not configured in Cloudflare Pages secrets.' }, { status: 500 })
  }

  const body: any = await ctx.request.json().catch(() => ({}))
  const symbol = String(body.symbol || '').trim().slice(0, 32)
  const currentPrice = Number(body.currentPrice) || 0
  const marketType = body.marketType === 'stock' ? 'stock' : 'crypto'
  const headlines = Array.isArray(body.headlines)
    ? body.headlines.slice(0, 10).map((h: unknown) => `- ${String(h || '').slice(0, 200)}`).join('\n')
    : ''

  if (!symbol) {
    return Response.json({ error: 'Missing symbol' }, { status: 400 })
  }

  const prompt = `
你是一位專業、犀利且帶有一點幣圈/美股網路幽默感 (Degen style) 的金融分析師。
請針對這筆資產進行極速的「AI 智能速報」分析。

【資產資訊】
- 代號：${symbol} (${marketType})
- 目前價格：$${currentPrice}

【近期市場頭條參考】
${headlines || '雷達目前無重大新聞，靠技術面或信仰支撐。'}

請直接以 JSON 格式回覆：包含 score (0-100情緖指標), bull (3點看漲理由), bear (3點看跌理由), summary (一句話總結)。
`

  try {
    const upstream = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            response_mime_type: 'application/json',
            response_schema: {
              type: 'OBJECT',
              properties: {
                score: { type: 'INTEGER', description: '0到100的情緒分數，大於50看漲，小於50看跌' },
                bull: { type: 'ARRAY', items: { type: 'STRING' }, description: '3個看漲理由(每個少於20字)' },
                bear: { type: 'ARRAY', items: { type: 'STRING' }, description: '3個看跌理由(每個少於20字)' },
                summary: { type: 'STRING', description: '一句話帶有幽默感的總結評價' }
              },
              required: ['score', 'bull', 'bear', 'summary']
            }
          }
        })
      }
    )

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => '')
      return Response.json({ error: `Gemini API 錯誤: ${upstream.status} ${errText}` }, { status: upstream.status })
    }

    const data: any = await upstream.json()
    const contentText = data.candidates?.[0]?.content?.parts?.[0]?.text
    if (!contentText) {
      return Response.json({ error: '未獲取到 AI 分析結果' }, { status: 502 })
    }

    const cleanJsonStr = String(contentText).replace(/^```json\s*/, '').replace(/\s*```$/, '').trim()
    return Response.json(JSON.parse(cleanJsonStr))
  } catch (err: any) {
    return Response.json({ error: err?.message || 'AI analysis failed' }, { status: 500 })
  }
}
