# 候春 · 2027 农历新年（丁未）

一个可以真跑起来的「新年倒计时 + 新年号留言 + 新年签 + 小游戏」站点。
前端一个 `public/index.html`，后端一个 Worker，数据放 D1。

功能一览：

- 倒计时（秒数带脉冲）、金尘飘落的星空背景、左侧随机竖排祝福
- 实时在线人数（90 秒内有心跳就算在线）
- 零点之后倒计时自动换成「新年好」祝福页
- 入席领「新年号」（0001 起），昵称唯一，8 位恢复码换设备找回
- 写留言 / 收信箱（正月初一零点才启封，带封蜡碎裂动画）
- 公共聊天：所有人一间大房，4 秒拉一次增量，头顶显示在线人数
- 星光墙 → 点星星看名帖，一键复制号码或写信
- 新年签：一天一签，64 支签文，同人同日永远同一支，可一键存成竖版图片
- 小游戏：放烟花（随时可放，每天一朵，累计次数榜）、打年兽（30 秒，总榜）
- 分享：一键复制带网址的邀请文案

- 倒计时目标：**2027-02-06 00:00（UTC+8，农历正月初一）**
- 收信开启时间：同一时刻，由**服务端**判断，改本地时钟绕不过去

---

## 文件说明

```
xinnian-2027/
├── public/index.html   前端（单文件，无外部依赖；双击可直接预览）
├── src/index.js        Worker API
├── schema.sql          建表语句（6 张表）
├── wrangler.toml       配置
├── package.json
└── demo/               两个特效演示页（可删，不影响部署）
```

`public/index.html` 有个降级设计：**放在 Cloudflare 上走真实接口；用 `file://` 双击打开、或 `/api` 不可达时，自动切成本地演示模式**（数据存 localStorage，页面顶部会出现「演示模式」小标）。
所以你可以先看效果，再接云端。

> 演示时加 `?fast=1`，倒计时会变成 8 秒，能直接看到封箱→启封→烟花那一套。
> 例：`index.html?fast=1`

---

## 从零部署（约 15 分钟）

```bash
cd xinnian-2027
npm install

# 1. 登录 Cloudflare（浏览器里点一下授权）
npx wrangler login

# 2. 建库，注意加 --location apac，主库放亚太，国内读得快
npx wrangler d1 create xinnian --location apac
#    把返回的 database_id 填进 wrangler.toml

# 3. 建表（远端）
npm run db:remote

# 4. 部署
npm run deploy
```

部署成功后会拿到一个 `https://xinnian-2027.<你的子域>.workers.dev` 地址。

### 必须做的一步：绑自己的域名

**`*.workers.dev` 在中国大陆基本打不开**（DNS 污染）。给同学用，一定要：

1. 买个域名（约 ¥70/年），NS 接到 Cloudflare
2. Workers 控制台 → 你的 Worker → Settings → Domains & Routes → Add custom domain
3. 用手机 4G/5G 实测一次

服务器在境外，**不需要 ICP 备案**。

---

## 本地调试

```bash
npm install
npm run db:local     # 本地建表
npm run dev          # http://localhost:8787
```

`wrangler dev` 起的是真实 Worker + 本地 D1，接口行为和线上一致。

---

## 数据结构

**users**：`no`（新年号，自增）/ `nickname` / `nickname_ci`（唯一）/ `token_hash`（设备令牌哈希）/ `recover_code` / `created_at`

**messages**：`from_no` / `to_no` / `body` / `created_at` / `opened_at`

**draws**：`user_no` / `day` / `sign_id` —— 新年签，`(user_no, day)` 唯一，一天一条

**fireworks**：`user_no` / `day` / `created_at` —— 烟火，`(user_no, day)` 唯一，一天一朵

**scores**：`user_no` / `game` / `score` / `hits` / `misses` / `day` —— 打年兽，每局都存，榜取每人最高分

**presence**：`user_no` / `seen_at` —— 在线心跳，`seen_at` 90 秒内算在线

**chat**：`id` / `user_no` / `body` / `created_at` —— 公共聊天，`id` 自增当游标

新年号由数据库 `AUTOINCREMENT` 分配，单条 INSERT 原子完成，**前端生成不了，也就不会撞号**。
注册失败（比如昵称重名）可能消耗一个号，出现跳号——这是正常的，别为了连续去写 `max+1`，并发下必然重复。

---

## 身份与找回

- 首次打开：前端生成一个 UUID 存 localStorage，之后每次请求都带 `X-Device-Token`
- 服务端只存 `sha256(token)`，数据库泄露也拿不到可用令牌
- 注册成功会给一个 **8 位恢复码**（去掉 0 O 1 I 这些易混字符）
- 换手机 / 清缓存后，用「新年号 + 恢复码」把号绑到新设备

⚠️ 恢复码只在注册时显示一次，页面上「我的新年号」可以再看。**丢了就真找不回来了**，这是不再做登录的代价。

---

## 已经内建的防护

| 位置 | 措施 |
|---|---|
| 昵称 | 2–12 字、禁纯数字、禁 `< > & 引号`、保留词拦截、唯一索引挡并发重名 |
| 留言 | 1–300 字、收件人必须存在、不能给自己发 |
| 频率 | 同一账号 10 分钟内最多 6 封 |
| SQL | 全部参数绑定 |
| 输出 | 前端一律 `textContent`，不走 `innerHTML` 拼接用户内容 |
| 时间锁 | `GET /api/messages` 服务端比对 `Date.now()/1000 >= OPEN_AT`，未开启只返回封存数量 |
| 烟花锁 | 不限零点前后，每人每天一朵，由 `(user_no, day)` 唯一索引保证，刷不出来 |
| 签号 | 服务端用 `user_no + 北京日期` 做 FNV 哈希定签，前端改不了，也重抽不了 |
| 游戏分 | 分数上限 96、一局时长校验（24–180 秒），超限不入榜 |
| 在线数 | `/api/ping` 只写自己那一行，查的是 90 秒窗口内的行数，页面隐藏时前端不再上报 |
| 聊天频率 | 同一人 60 秒内最多 8 条，超了 429；单条 200 字上限 |

对公网开放后如果被刷，再补：Cloudflare Turnstile 人机验证、按 IP 的 Rate Limiting、敏感词表（`src/index.js` 里的 `BAD_WORDS`）。

---

## 想改的地方

| 想改什么 | 改哪 |
|---|---|
| 开启时间 | `wrangler.toml` 的 `OPEN_AT`（Unix 秒），前端会从 `/api/time` 自动同步 |
| 倒计时文案 / 目标名 | `public/index.html` 里 `hero-sub`、`eyebrow` |
| 留言字数上限 | `src/index.js` 的 `BODY_MAX` + HTML 里 `maxlength` |
| 频率限制 | `handleSend` 里 `rl.c >= 6` 和 `now - 600` |
| 配色 | `public/index.html` 顶部 `:root` 里的 `--gold` / `--red` |
| 签文 / 签数 | `public/index.html` 里的 `SIGNS` 数组（改条数要同步 `src/index.js` 的 `SIGN_COUNT`） |
| 打年兽难度 | `spawnLoop()` 里的 `wait` 和 `popBeast()` 里的 `stay` |
| 榜单称号 | 前端 `FW_TITLES` / `NIAN_TITLES` |
| 左侧祝福语 | 前端 `SIDE_WISHES` 数组，每次进站随机一条 |
| 聊天轮询 | 前端 `openChat()` 里的 `4000`（毫秒），调大更省额度 |
| 聊天限流 | `src/index.js` 里的 `CHAT_RATE` 与 `CHAT_MAX_LEN` |
| 新年祝福 | 前端 `#newyear-wish` 里的两行文字 |

---

## 接口一览

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/time` | 服务器时间 + 开启时刻（前端校准用） |
| POST | `/api/register` | 入席，分配新年号 |
| GET | `/api/me` | 当前设备绑定的用户 |
| POST | `/api/restore` | 新年号 + 恢复码找回 |
| GET | `/api/lookup?no=7` | 查某编号的昵称 |
| POST | `/api/messages` | 寄信 |
| GET | `/api/messages` | 收信（未开启只返回封存数量） |
| GET | `/api/stats` | 总人数 / 总信件 / 星光墙 |
| POST | `/api/ping` | 在线心跳，返回 `{online}` |
| POST | `/api/chat` | 发言，返回新消息 id |
| GET | `/api/chat?after=12` | 拉增量；`after=0` 拿最近 50 条 |
| GET | `/api/fortune` | 今日签（同人同日固定） |
| POST | `/api/fireworks` | 放一朵（零点后，每天一次） |
| GET | `/api/fireworks` | 烟花墙 + 次数榜 |
| POST | `/api/scores` | 提交打年兽成绩 |
| GET | `/api/scores?game=nian` | 年兽总榜 + 我的名次 |

---

## 免费额度（够不够）

Workers 10 万请求/天、D1 5GB + 500 万行读/天 + 10 万行写/天。
同学小圈子几百人、跨年夜峰值几万请求，完全在免费额度内。爆了升级 Workers Paid 是 $5/月，不用改架构。
