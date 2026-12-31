/**
 * 候春 · 新年倒计时
 * Cloudflare Worker + D1
 *
 * 路由：
 *   GET  /api/time             服务器时间（前端用来校准倒计时）
 *   POST /api/register         入席，分配新年号
 *   GET  /api/me               当前设备对应的用户
 *   POST /api/restore          用「新年号 + 恢复码」把号绑到新设备
 *   GET  /api/lookup?no=7      查某编号的昵称
 *   POST /api/messages         寄信
 *   GET  /api/messages         收信（正月初一前只返回封存数量）
 *   GET  /api/stats            总人数 / 总信件 / 星光墙数据
 */

const OPEN_AT_DEFAULT = 1801843200; // 2027-02-06 00:00:00 UTC+8
const NICK_MIN = 2;
const NICK_MAX = 12;
const BODY_MAX = 300;
const RESERVED = ["管理员", "官方", "客服", "系统", "admin", "root", "system"];
const BAD_WORDS = []; // 小圈子可留空；对公网开放时在这里补词

/* ---------------- 通用小工具 ---------------- */

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function fail(error, status = 400) {
  return json({ error }, status);
}

function openAtSeconds(env) {
  const v = Number(env.OPEN_AT);
  return Number.isFinite(v) && v > 0 ? v : OPEN_AT_DEFAULT;
}

function pad4(n) {
  return String(n).padStart(4, "0");
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // 去掉 0 O 1 I

function makeRecoverCode() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < 8; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

function cleanNickname(raw) {
  if (typeof raw !== "string") return { error: "名字不能为空" };
  const s = raw
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .replace(/\s+/g, " ");
  const len = [...s].length;
  if (len < NICK_MIN) return { error: `名字至少 ${NICK_MIN} 个字` };
  if (len > NICK_MAX) return { error: `名字最多 ${NICK_MAX} 个字` };
  if (/^\d+$/.test(s)) return { error: "名字不能是纯数字" };
  if (/[<>&"'`\\/]/.test(s)) return { error: "名字里别用 < > & 引号这类符号" };
  if (RESERVED.some((w) => s.toLowerCase().includes(w))) {
    return { error: "这个昵称被保留了，换一个吧" };
  }
  return { nickname: s };
}

function publicUser(row) {
  return { no: row.no, nickname: row.nickname };
}

/* ---------------- 鉴权 ---------------- */

async function currentUser(env, request) {
  const token = request.headers.get("X-Device-Token");
  if (!token) return null;
  const hash = await sha256(token);
  return await env.DB.prepare(
    "SELECT no, nickname, recover_code, created_at FROM users WHERE token_hash = ?"
  )
    .bind(hash)
    .first();
}

/* ---------------- 各个接口 ---------------- */

async function handleRegister(request, env) {
  const token = request.headers.get("X-Device-Token");
  if (!token) return fail("缺少设备标识", 400);

  // 同一台设备重复注册：直接返回原来的号，幂等
  const existing = await currentUser(env, request);
  if (existing) {
    return json({ user: publicUser(existing), recoverCode: existing.recover_code });
  }

  const body = await request.json().catch(() => ({}));
  const checked = cleanNickname(body.nickname);
  if (checked.error) return fail(checked.error, 400);

  const code = makeRecoverCode();
  const now = Math.floor(Date.now() / 1000);
  const hash = await sha256(token);

  try {
    const res = await env.DB.prepare(
      "INSERT INTO users (nickname, nickname_ci, token_hash, recover_code, created_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind(checked.nickname, checked.nickname.toLowerCase(), hash, code, now)
      .run();

    const no = res.meta && res.meta.last_row_id;
    return json({ user: { no, nickname: checked.nickname }, recoverCode: code });
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    if (msg.includes("UNIQUE")) {
      return json({ error: "该昵称已存在，换一个吧", code: "nickname_taken" }, 409);
    }
    throw err;
  }
}

async function handleRestore(request, env) {
  const token = request.headers.get("X-Device-Token");
  if (!token) return fail("缺少设备标识", 400);

  const mine = await currentUser(env, request);
  if (mine) {
    return fail(`这台设备已经绑定了新年号 ${pad4(mine.no)}`, 409);
  }

  const body = await request.json().catch(() => ({}));
  const no = Number(body.no);
  const code = String(body.code || "").trim().toUpperCase();
  if (!Number.isInteger(no) || no <= 0) return fail("新年号格式不对", 400);
  if (code.length < 6) return fail("恢复码不对", 400);

  const row = await env.DB.prepare(
    "SELECT no, nickname, recover_code FROM users WHERE no = ?"
  )
    .bind(no)
    .first();

  if (!row || row.recover_code !== code) return fail("新年号或恢复码不对", 401);

  const hash = await sha256(token);
  await env.DB.prepare("UPDATE users SET token_hash = ? WHERE no = ?").bind(hash, no).run();

  return json({ user: publicUser(row), recoverCode: row.recover_code });
}

async function handleSend(request, env) {
  const me = await currentUser(env, request);
  if (!me) return fail("请先入席", 401);

  const body = await request.json().catch(() => ({}));
  const toNo = Number(body.toNo);
  if (!Number.isInteger(toNo) || toNo <= 0) return fail("收件编号格式不对", 400);
  if (toNo === me.no) return fail("不能给自己写信", 400);

  const text = String(body.body || "").replace(/\r\n/g, "\n").trim();
  const len = [...text].length;
  if (len === 0) return fail("写点什么吧", 400);
  if (len > BODY_MAX) return fail(`留言最多 ${BODY_MAX} 字`, 400);
  if (BAD_WORDS.some((w) => text.includes(w))) return fail("这段内容不太合适，改一下再发", 400);

  const target = await env.DB.prepare("SELECT no, nickname FROM users WHERE no = ?")
    .bind(toNo)
    .first();
  if (!target) return fail("没有这个新年号", 404);

  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - 600;
  const rl = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM messages WHERE from_no = ? AND created_at > ?"
  )
    .bind(me.no, windowStart)
    .first();
  if (rl && rl.c >= 6) return fail("写得有点急，歇一会儿再寄", 429);

  await env.DB.prepare(
    "INSERT INTO messages (from_no, to_no, body, created_at) VALUES (?, ?, ?, ?)"
  )
    .bind(me.no, toNo, text, now)
    .run();

  return json({ ok: true, to: { no: target.no, nickname: target.nickname } });
}

async function handleInbox(request, env) {
  const me = await currentUser(env, request);
  if (!me) return fail("请先入席", 401);

  const now = Math.floor(Date.now() / 1000);
  const openAt = openAtSeconds(env);

  const countRow = await env.DB.prepare("SELECT COUNT(*) AS c FROM messages WHERE to_no = ?")
    .bind(me.no)
    .first();
  const count = countRow ? countRow.c : 0;

  // 时间锁：没到正月初一，一个字都不给
  if (now < openAt) {
    return json({ locked: true, openAt: openAt * 1000, count });
  }

  const rows = await env.DB.prepare(
    `SELECT m.id, m.body, m.created_at,
            u.no AS from_no, u.nickname AS from_nick
       FROM messages m
       JOIN users u ON u.no = m.from_no
      WHERE m.to_no = ?
      ORDER BY m.created_at DESC
      LIMIT 300`
  )
    .bind(me.no)
    .all();

  await env.DB.prepare("UPDATE messages SET opened_at = ? WHERE to_no = ? AND opened_at IS NULL")
    .bind(now, me.no)
    .run();

  return json({ locked: false, openAt: openAt * 1000, count, messages: rows.results || [] });
}

async function handleStats(env) {
  const [total, letters, stars] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS c FROM users").first(),
    env.DB.prepare("SELECT COUNT(*) AS c FROM messages").first(),
    env.DB.prepare("SELECT no, nickname FROM users ORDER BY no ASC LIMIT 240").all(),
  ]);

  return json({
    users: total ? total.c : 0,
    letters: letters ? letters.c : 0,
    stars: stars.results || [],
  });
}

/* ---------------- 北京时间的「今天」 ---------------- */

const DAY_MS = 86400000;
const BJ_OFFSET = 8 * 3600 * 1000;

function bjDay(ms) {
  const d = new Date(ms + BJ_OFFSET);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const da = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${da}`;
}

// 次日零点（北京时间）的时间戳，用来告诉前端「距下一签还有多久」
function nextDayStart(ms) {
  const t = ms + BJ_OFFSET;
  return Math.floor(t / DAY_MS) * DAY_MS + DAY_MS - BJ_OFFSET;
}

/* ---------------- 新年签 ---------------- */

const SIGN_COUNT = 64;

// FNV-1a：同一个人同一天，算出来永远是同一支
function signFor(no, day) {
  const s = `${no}@${day}`;
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (Math.abs(h) % SIGN_COUNT) + 1;
}

async function handleFortune(request, env) {
  const me = await currentUser(env, request);
  if (!me) return fail("请先入席", 401);

  const now = Date.now();
  const day = bjDay(now);

  let row = await env.DB.prepare("SELECT sign_id FROM draws WHERE user_no = ? AND day = ?")
    .bind(me.no, day)
    .first();

  let isNew = false;
  if (!row) {
    await env.DB.prepare("INSERT OR IGNORE INTO draws (user_no, day, sign_id, created_at) VALUES (?, ?, ?, ?)")
      .bind(me.no, day, signFor(me.no, day), Math.floor(now / 1000))
      .run();
    row = await env.DB.prepare("SELECT sign_id FROM draws WHERE user_no = ? AND day = ?")
      .bind(me.no, day)
      .first();
    isNew = true;
  }

  const total = await env.DB.prepare("SELECT COUNT(*) AS c FROM draws").first();

  return json({
    day,
    signId: row ? row.sign_id : signFor(me.no, day),
    isNew,
    nextAt: nextDayStart(now),
    total: total ? total.c : 0,
  });
}

/* ---------------- 公共聊天 ---------------- */

const CHAT_MAX_LEN = 200;
const CHAT_RATE = { count: 8, window: 60 }; // 60 秒最多 8 条

async function handleChatSend(request, env) {
  const me = await currentUser(env, request);
  if (!me) return fail("请先入席", 401);

  const body = await request.json().catch(() => ({}));
  const text = String(body.body || "").replace(/\s+$/, "").trim();
  if (!text) return fail("说点什么吧", 400);
  if (text.length > CHAT_MAX_LEN) return fail("一条最多 " + CHAT_MAX_LEN + " 字", 400);

  const now = Math.floor(Date.now() / 1000);
  const recent = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM chat WHERE user_no = ? AND created_at > ?"
  )
    .bind(me.no, now - CHAT_RATE.window)
    .first();
  if (recent && recent.c >= CHAT_RATE.count) {
    return fail("说太快了，歇一分钟再来", 429);
  }

  const r = await env.DB.prepare(
    "INSERT INTO chat (user_no, body, created_at) VALUES (?, ?, ?)"
  )
    .bind(me.no, text, now)
    .run();

  return json({ ok: true, id: r.meta ? r.meta.last_row_id : 0, at: now });
}

async function handleChatList(request, env, url) {
  const after = Number(url.searchParams.get("after") || 0);
  let rows;

  if (after > 0) {
    rows = await env.DB.prepare(
      `SELECT c.id, c.user_no AS no, u.nickname, c.body, c.created_at
         FROM chat c JOIN users u ON u.no = c.user_no
        WHERE c.id > ?
        ORDER BY c.id ASC
        LIMIT 120`
    )
      .bind(after)
      .all();
  } else {
    rows = await env.DB.prepare(
      `SELECT * FROM (
         SELECT c.id, c.user_no AS no, u.nickname, c.body, c.created_at
           FROM chat c JOIN users u ON u.no = c.user_no
          ORDER BY c.id DESC
          LIMIT 50
       ) ORDER BY id ASC`
    ).all();
  }

  return json({ messages: rows.results || [] });
}

/* ---------------- 在线心跳 ---------------- */

const PRESENCE_WINDOW = 90; // 秒；前端每 45 秒报一次，容忍丢一拍

async function handlePing(request, env) {
  const me = await currentUser(env, request);
  if (!me) return json({ online: 0 });

  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    "INSERT INTO presence (user_no, seen_at) VALUES (?, ?) ON CONFLICT(user_no) DO UPDATE SET seen_at = excluded.seen_at"
  )
    .bind(me.no, now)
    .run();

  const row = await env.DB.prepare("SELECT COUNT(*) AS c FROM presence WHERE seen_at >= ?")
    .bind(now - PRESENCE_WINDOW)
    .first();

  return json({ online: row ? row.c : 1 });
}

/* ---------------- 烟火 ---------------- */

async function handleFireworkSend(request, env) {
  const me = await currentUser(env, request);
  if (!me) return fail("请先入席", 401);

  // 烟火不分零点前后，只限「每人每天一朵」
  const now = Date.now();
  const day = bjDay(now);
  const had = await env.DB.prepare("SELECT id FROM fireworks WHERE user_no = ? AND day = ?")
    .bind(me.no, day)
    .first();
  if (had) return json({ error: "今天已经放过了，明天再来", code: "fw_done" }, 409);

  await env.DB.prepare("INSERT OR IGNORE INTO fireworks (user_no, day, created_at) VALUES (?, ?, ?)")
    .bind(me.no, day, Math.floor(now / 1000))
    .run();

  const mine = await env.DB.prepare("SELECT COUNT(*) AS c FROM fireworks WHERE user_no = ?")
    .bind(me.no)
    .first();

  return json({ ok: true, day, mineCount: mine ? mine.c : 1 });
}

async function handleFireworkBoard(request, env) {
  const me = await currentUser(env, request);

  const now = Date.now();
  const today = bjDay(now);

  const [totalRow, peopleRow, rows] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS c FROM fireworks").first(),
    env.DB.prepare("SELECT COUNT(DISTINCT user_no) AS c FROM fireworks").first(),
    env.DB.prepare(
      `SELECT f.user_no AS no, u.nickname, COUNT(*) AS c, MIN(f.created_at) AS first_at
         FROM fireworks f JOIN users u ON u.no = f.user_no
        GROUP BY f.user_no
        ORDER BY c DESC, first_at ASC
        LIMIT 50`
    ).all(),
  ]);

  const board = rows.results || [];
  let mine = { count: 0, todayDone: false, rank: 0 };
  if (me) {
    const m = await env.DB.prepare("SELECT COUNT(*) AS c FROM fireworks WHERE user_no = ?")
      .bind(me.no)
      .first();
    const t = await env.DB.prepare("SELECT id FROM fireworks WHERE user_no = ? AND day = ?")
      .bind(me.no, today)
      .first();
    const count = m ? m.c : 0;
    mine = {
      count,
      todayDone: !!t,
      rank: count > 0 ? board.filter((b) => b.c > count).length + 1 : 0,
    };
  }

  return json({
    total: totalRow ? totalRow.c : 0,
    people: peopleRow ? peopleRow.c : 0,
    board: board.map((b) => ({ no: b.no, nickname: b.nickname, count: b.c })),
    mine,
  });
}

/* ---------------- 打年兽 ---------------- */

const NIAN_MAX_SCORE = 96; // 30 秒的理论上限，超过就当作异常

async function handleScoreSend(request, env) {
  const me = await currentUser(env, request);
  if (!me) return fail("请先入席", 401);

  const body = await request.json().catch(() => ({}));
  const game = String(body.game || "nian");
  if (game !== "nian") return fail("没有这个游戏", 400);

  const score = Number(body.score);
  const hits = Number(body.hits || 0);
  const misses = Number(body.misses || 0);
  if (!Number.isInteger(score) || score < 0 || score > NIAN_MAX_SCORE) {
    return fail("这一局的分数不对，不入榜", 400);
  }
  if (!Number.isInteger(hits) || hits < 0 || hits > NIAN_MAX_SCORE) return fail("这一局不算数", 400);

  // 一局 30 秒：太快或太慢的提交都不收
  const startedAt = Number(body.startedAt);
  if (Number.isFinite(startedAt) && startedAt > 0) {
    const dur = Date.now() - startedAt;
    if (dur < 24000 || dur > 180000) return fail("这一局时间对不上，不入榜", 400);
  }

  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO scores (user_no, game, score, hits, misses, day, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  )
    .bind(
      me.no,
      game,
      score,
      Math.max(0, Math.min(hits, NIAN_MAX_SCORE)),
      Math.max(0, misses),
      bjDay(now),
      Math.floor(now / 1000)
    )
    .run();

  const best = await env.DB.prepare("SELECT MAX(score) AS m FROM scores WHERE game = ? AND user_no = ?")
    .bind(game, me.no)
    .first();
  const better = await env.DB.prepare(
    `SELECT COUNT(*) AS c FROM (
       SELECT user_no, MAX(score) AS m FROM scores WHERE game = ? GROUP BY user_no
     ) WHERE m > ?`
  )
    .bind(game, best && best.m ? best.m : score)
    .first();

  return json({ ok: true, best: best && best.m ? best.m : score, rank: (better ? better.c : 0) + 1 });
}

async function handleScoreBoard(request, env, url) {
  const game = url.searchParams.get("game") || "nian";
  if (game !== "nian") return fail("没有这个游戏", 400);

  const me = await currentUser(env, request);
  const rows = await env.DB.prepare(
    `SELECT s.user_no AS no, u.nickname, MAX(s.score) AS score, COUNT(*) AS plays
       FROM scores s JOIN users u ON u.no = s.user_no
      WHERE s.game = ?
      GROUP BY s.user_no
      ORDER BY score DESC, plays ASC, s.user_no ASC
      LIMIT 20`
  )
    .bind(game)
    .all();

  const board = rows.results || [];
  let mine = { best: 0, rank: 0, plays: 0 };
  if (me) {
    const b = await env.DB.prepare(
      "SELECT MAX(score) AS m, COUNT(*) AS p FROM scores WHERE game = ? AND user_no = ?"
    )
      .bind(game, me.no)
      .first();
    const best = b && b.m ? b.m : 0;
    mine = {
      best,
      plays: b ? b.p : 0,
      rank: best > 0 ? board.filter((r) => r.score > best).length + 1 : 0,
    };
  }

  return json({ board: board.map((r) => ({ no: r.no, nickname: r.nickname, score: r.score })), mine });
}

/* ---------------- 路由 ---------------- */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (!url.pathname.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }

    const path = url.pathname.slice(4) || "/";
    const method = request.method;

    try {
      if (path === "/time" && method === "GET") {
        return json({ now: Date.now(), openAt: openAtSeconds(env) * 1000 });
      }

      if (path === "/register" && method === "POST") {
        return await handleRegister(request, env);
      }

      if (path === "/me" && method === "GET") {
        const me = await currentUser(env, request);
        if (!me) return fail("未注册", 401);
        return json({ user: publicUser(me), recoverCode: me.recover_code });
      }

      if (path === "/restore" && method === "POST") {
        return await handleRestore(request, env);
      }

      if (path === "/lookup" && method === "GET") {
        const no = Number(url.searchParams.get("no"));
        if (!Number.isInteger(no) || no <= 0) return fail("编号格式不对", 400);
        const row = await env.DB.prepare("SELECT no, nickname FROM users WHERE no = ?")
          .bind(no)
          .first();
        if (!row) return fail("没有这个新年号", 404);
        return json({ user: row });
      }

      if (path === "/messages" && method === "POST") {
        return await handleSend(request, env);
      }

      if (path === "/messages" && method === "GET") {
        return await handleInbox(request, env);
      }

      if (path === "/stats" && method === "GET") {
        return await handleStats(env);
      }

      if (path === "/chat" && method === "POST") {
        return await handleChatSend(request, env);
      }

      if (path === "/chat" && method === "GET") {
        return await handleChatList(request, env, url);
      }

      if (path === "/ping" && method === "POST") {
        return await handlePing(request, env);
      }

      if (path === "/fortune" && method === "GET") {
        return await handleFortune(request, env);
      }

      if (path === "/fireworks" && method === "POST") {
        return await handleFireworkSend(request, env);
      }

      if (path === "/fireworks" && method === "GET") {
        return await handleFireworkBoard(request, env);
      }

      if (path === "/scores" && method === "POST") {
        return await handleScoreSend(request, env);
      }

      if (path === "/scores" && method === "GET") {
        return await handleScoreBoard(request, env, url);
      }

      return fail("接口不存在", 404);
    } catch (err) {
      return json({ error: "服务开小差了，稍后再试", detail: String(err && err.message ? err.message : err) }, 500);
    }
  },
};
