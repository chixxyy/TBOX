-- ============================================================================
-- TradingBox 完整資料庫重置與 Admin 帳號初始化腳本 (Supabase SQL Editor)
-- 功能：
-- 1. 徹底清空所有資料表與所有舊用戶 (auth.users)
-- 2. 重建所有業務資料表 (messages, profiles, price_alerts, portfolio,
--    virtual_accounts, virtual_portfolio, virtual_pending_orders, sports_predictions)
-- 3. 自動建立預設管理員帳號：
--    帳號 1: a27976566@gmail.com / 密碼: admin1234
--    帳號 2: admin@tradingbox.com / 密碼: admin1234
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 0. 徹底清空現有業務資料表與舊用戶
DROP TABLE IF EXISTS sports_predictions CASCADE;
DROP TABLE IF EXISTS virtual_pending_orders CASCADE;
DROP TABLE IF EXISTS virtual_portfolio CASCADE;
DROP TABLE IF EXISTS virtual_accounts CASCADE;
DROP TABLE IF EXISTS portfolio CASCADE;
DROP TABLE IF EXISTS price_alerts CASCADE;
DROP TABLE IF EXISTS messages CASCADE;
DROP TABLE IF EXISTS profiles CASCADE;

-- 清空所有舊註冊用戶
DELETE FROM auth.identities;
DELETE FROM auth.users;

-- 1. 建立 messages 討論區留言表
CREATE TABLE messages (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid REFERENCES auth.users ON DELETE CASCADE NOT NULL,
  user_name text NOT NULL,
  avatar text NOT NULL,
  text text NOT NULL,
  news_share jsonb,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Anyone can read messages" ON messages FOR SELECT USING (true);
CREATE POLICY "Authenticated users can insert messages" ON messages FOR INSERT WITH CHECK (auth.role() = 'authenticated');
CREATE POLICY "Users and admins can update messages" ON messages FOR UPDATE USING (
  auth.uid() = user_id OR auth.jwt() ->> 'email' IN ('a27976566@gmail.com', 'admin@tradingbox.com')
);
CREATE POLICY "Users and admins can delete messages" ON messages FOR DELETE USING (
  auth.uid() = user_id OR auth.jwt() ->> 'email' IN ('a27976566@gmail.com', 'admin@tradingbox.com')
);

-- 2. 建立 profiles 用戶個人檔案表
CREATE TABLE profiles (
  id uuid REFERENCES auth.users ON DELETE CASCADE PRIMARY KEY,
  full_name text,
  avatar_url text,
  bio text,
  updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public profiles are viewable by everyone" ON profiles FOR SELECT USING (true);
CREATE POLICY "Users can insert their own profile" ON profiles FOR INSERT WITH CHECK (auth.uid() = id);
CREATE POLICY "Users can update their own profile" ON profiles FOR UPDATE USING (auth.uid() = id);

-- 3. 建立 price_alerts 到價提醒表
CREATE TABLE price_alerts (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid REFERENCES auth.users ON DELETE CASCADE NOT NULL,
  symbol text NOT NULL,
  target_price numeric NOT NULL,
  condition text NOT NULL,
  triggered boolean DEFAULT false,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE price_alerts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can manage their own alerts" ON price_alerts FOR ALL USING (auth.uid() = user_id);

-- 4. 建立 portfolio 個人記帳持倉表
CREATE TABLE portfolio (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid REFERENCES auth.users ON DELETE CASCADE NOT NULL,
  symbol text NOT NULL,
  amount numeric NOT NULL,
  entry_price numeric NOT NULL,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE portfolio ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can manage their own portfolio" ON portfolio FOR ALL USING (auth.uid() = user_id);

-- 5. 建立 virtual_accounts 模擬交易現金帳戶表
CREATE TABLE virtual_accounts (
  user_id uuid REFERENCES auth.users ON DELETE CASCADE PRIMARY KEY,
  cash numeric DEFAULT 100000.00 NOT NULL,
  updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE virtual_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can manage their own virtual account" ON virtual_accounts FOR ALL USING (auth.uid() = user_id);

-- 6. 建立 virtual_portfolio 模擬交易持倉表
CREATE TABLE virtual_portfolio (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid REFERENCES auth.users ON DELETE CASCADE NOT NULL,
  symbol text NOT NULL,
  amount numeric NOT NULL,
  entry_price numeric NOT NULL,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE virtual_portfolio ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can manage their own virtual portfolio" ON virtual_portfolio FOR ALL USING (auth.uid() = user_id);

-- 7. 建立 virtual_pending_orders 模擬交易限價委託表
CREATE TABLE virtual_pending_orders (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid REFERENCES auth.users ON DELETE CASCADE NOT NULL,
  symbol text NOT NULL,
  type text NOT NULL,
  amount numeric NOT NULL,
  limit_price numeric NOT NULL,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE virtual_pending_orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can manage their own virtual orders" ON virtual_pending_orders FOR ALL USING (auth.uid() = user_id);

-- 8. 建立 sports_predictions 運動賽事預測表
CREATE TABLE sports_predictions (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid REFERENCES auth.users ON DELETE CASCADE NOT NULL,
  match_id text NOT NULL,
  sport_type text NOT NULL,
  home_team text NOT NULL,
  away_team text NOT NULL,
  commence_time text NOT NULL,
  predicted_outcome text NOT NULL,
  status text DEFAULT 'pending' NOT NULL,
  home_score integer,
  away_score integer,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE sports_predictions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can manage their own sports predictions" ON sports_predictions FOR ALL USING (auth.uid() = user_id);

-- 9. 自動植入預設管理員帳號 (密碼皆為: admin1234)
DO $$
DECLARE
  admin1_id uuid := '00000000-0000-4000-a000-000000000001';
  admin2_id uuid := '00000000-0000-4000-a000-000000000002';
BEGIN
  -- Admin 1: a27976566@gmail.com
  INSERT INTO auth.users (
    instance_id, id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token
  ) VALUES (
    '00000000-0000-0000-0000-000000000000', admin1_id, 'authenticated', 'authenticated',
    'a27976566@gmail.com', crypt('admin1234', gen_salt('bf')),
    now(), '{"provider":"email","providers":["email"]}',
    '{"full_name":"Admin","avatar_url":"https://ui-avatars.com/api/?name=Admin&background=3b82f6&color=fff&rounded=true"}',
    now(), now(), '', '', '', ''
  );

  INSERT INTO auth.identities (
    id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at
  ) VALUES (
    gen_random_uuid(), admin1_id, admin1_id::text,
    format('{"sub":"%s","email":"a27976566@gmail.com"}', admin1_id)::jsonb,
    'email', now(), now(), now()
  );

  INSERT INTO public.profiles (id, full_name, avatar_url, bio)
  VALUES (admin1_id, 'Admin', 'https://ui-avatars.com/api/?name=Admin&background=3b82f6&color=fff&rounded=true', 'TradingBox System Administrator');

  -- Admin 2: admin@tradingbox.com
  INSERT INTO auth.users (
    instance_id, id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token
  ) VALUES (
    '00000000-0000-0000-0000-000000000000', admin2_id, 'authenticated', 'authenticated',
    'admin@tradingbox.com', crypt('admin1234', gen_salt('bf')),
    now(), '{"provider":"email","providers":["email"]}',
    '{"full_name":"Admin","avatar_url":"https://ui-avatars.com/api/?name=Admin&background=6366f1&color=fff&rounded=true"}',
    now(), now(), '', '', '', ''
  );

  INSERT INTO auth.identities (
    id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at
  ) VALUES (
    gen_random_uuid(), admin2_id, admin2_id::text,
    format('{"sub":"%s","email":"admin@tradingbox.com"}', admin2_id)::jsonb,
    'email', now(), now(), now()
  );

  INSERT INTO public.profiles (id, full_name, avatar_url, bio)
  VALUES (admin2_id, 'Admin', 'https://ui-avatars.com/api/?name=Admin&background=6366f1&color=fff&rounded=true', 'TradingBox System Administrator');
END $$;
