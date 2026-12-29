# TradingBox Cloudflare Pages & D1 維運指令速查

專案名稱：`tradingbox`  
D1 資料庫名稱：`tradingbox-db`  
正式環境網址：`https://tradingbox.pages.dev`  
Production 分支：`backup-before-cloudflare`

---

## 1. 建置與部署

```bash
# 重新建置並部署到正式環境 (Production)
npm run build && npx wrangler pages deploy dist --project-name tradingbox --branch=backup-before-cloudflare
```

```bash
# 查看近期部署紀錄
npx wrangler pages deployment list --project-name tradingbox
```

---

## 2. D1 資料庫查詢

```bash
# 查看所有註冊帳號
npx wrangler d1 execute tradingbox-db --remote --command "SELECT id, email, full_name, created_at FROM users ORDER BY created_at DESC;"

# 查看各資料表筆數統計
npx wrangler d1 execute tradingbox-db --remote --command "SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM messages) AS messages, (SELECT COUNT(*) FROM portfolio) AS portfolio, (SELECT COUNT(*) FROM virtual_portfolio) AS virtual_portfolio, (SELECT COUNT(*) FROM sports_predictions) AS predictions;"

# 查看最新 20 則討論區留言
npx wrangler d1 execute tradingbox-db --remote --command "SELECT id, user_name, text, created_at FROM messages ORDER BY created_at DESC LIMIT 20;"

# 查看模擬交易排行榜 (現金 + 持倉成本)
npx wrangler d1 execute tradingbox-db --remote --command "SELECT u.email, u.full_name, va.cash FROM virtual_accounts va JOIN users u ON u.id = va.user_id ORDER BY va.cash DESC;"
```

---

## 3. 用戶管理與資料清理

```bash
# 刪除特定用戶（CASCADE 會一併清除該用戶的留言、持倉、掛單與預測）
npx wrangler d1 execute tradingbox-db --remote --command "DELETE FROM users WHERE email = 'target@example.com';"

# 清空所有討論區留言
npx wrangler d1 execute tradingbox-db --remote --command "DELETE FROM messages;"

# 重置特定用戶的模擬帳戶現金為 $100,000
npx wrangler d1 execute tradingbox-db --remote --command "UPDATE virtual_accounts SET cash = 100000 WHERE user_id = (SELECT id FROM users WHERE email = 'a27976566@gmail.com');"
```

---

## 4. Secrets 環境變數管理

```bash
# 列出已設定的後端 Secrets
npx wrangler pages secret list --project-name tradingbox

# 更新 ODDS_API_KEY 或 JWT_SECRET（設定後需重新 deploy 才會生效）
npx wrangler pages secret put ODDS_API_KEY --project-name tradingbox
npx wrangler pages secret put JWT_SECRET --project-name tradingbox
```

---

## 5. 重建資料庫 Schema

```bash
# 匯入 d1_schema.sql（IF NOT EXISTS，安全不刪既有資料）
npx wrangler d1 execute tradingbox-db --remote --file=d1_schema.sql
```
