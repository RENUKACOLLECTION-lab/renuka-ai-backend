const crypto = require("crypto");

const ALLOWED_ORIGINS = new Set([
  "https://renukacollection-lab.github.io",
  "https://dalalraghavmukesh-create.github.io"
]);

const QUIZZES = [
  { question: "Which tool is commonly used to cut paper neatly for crafts?", options: ["Spoon", "Scissors", "Comb", "Cup"], answer: 1 },
  { question: "Which material is commonly used to stitch fabric?", options: ["Thread", "Sand", "Glass", "Chalk"], answer: 0 },
  { question: "If one item costs ₹20, what do 3 items cost before delivery?", options: ["₹40", "₹50", "₹60", "₹80"], answer: 2 },
  { question: "Which of these is a colour?", options: ["Cotton", "Gold", "Needle", "Glue"], answer: 1 },
  { question: "Which tool can help attach two craft pieces?", options: ["Glue", "Water only", "Paper clip picture", "Ruler only"], answer: 0 },
  { question: "A product costs ₹100 and has a 10% discount. What is the discount amount?", options: ["₹1", "₹5", "₹10", "₹20"], answer: 2 },
  { question: "Which item is most associated with sewing?", options: ["Needle", "Paintbrush", "Glue gun", "Tape measure for roads"], answer: 0 }
];

function send(res, status, data) { return res.status(status).json(data); }
function dateInIndia() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date());
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
function quizForDate(date) {
  const day = Math.floor(Date.parse(`${date}T00:00:00Z`) / 86400000);
  return QUIZZES[((day % QUIZZES.length) + QUIZZES.length) % QUIZZES.length];
}

module.exports = async function handler(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Cache-Control", "no-store");
  if (origin && !ALLOWED_ORIGINS.has(origin)) return send(res, 403, { error: "Origin not allowed." });
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") { res.setHeader("Allow", "POST, OPTIONS"); return send(res, 405, { error: "Use POST." }); }

  const supabaseUrl = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const apiKey = process.env.SUPABASE_ANON_KEY || serviceKey;
  if (!supabaseUrl || !serviceKey || !apiKey) return send(res, 500, { error: "Golden Surprise is not configured on the server." });

  try {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) return send(res, 400, { error: "Request body must be a JSON object." });
    const action = typeof body.action === "string" ? body.action : "";
    if (!["question", "answer", "redeem"].includes(action)) return send(res, 400, { error: "Unknown Golden Surprise action." });
    const authHeader = req.headers.authorization || "";
    const tokenMatch = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!tokenMatch) return send(res, 401, { error: "Sign in to your customer account first." });
    const authResponse = await fetch(supabaseUrl + "/auth/v1/user", {
      headers: { apikey: apiKey, Authorization: "Bearer " + tokenMatch[1] },
      signal: AbortSignal.timeout(10000)
    });
    if (!authResponse.ok) return send(res, 401, { error: "Your session expired. Please sign in again." });
    const authUser = await authResponse.json();
    if (!authUser || !authUser.id) return send(res, 401, { error: "Could not verify your customer account." });
    const userId = authUser.id;
    const baseHeaders = { apikey: serviceKey, Authorization: "Bearer " + serviceKey, "Content-Type": "application/json" };

    async function restGet(table, params) {
      const url = new URL(`${supabaseUrl}/rest/v1/${table}`);
      url.search = new URLSearchParams(params).toString();
      const response = await fetch(url, { headers: baseHeaders, signal: AbortSignal.timeout(10000) });
      const raw = await response.text();
      let data; try { data = raw ? JSON.parse(raw) : []; } catch { data = []; }
      if (!response.ok) { console.error("Golden Surprise database read failed", table, response.status, raw); throw new Error("Could not check Golden Surprise records. Confirm the SQL migration is installed."); }
      return data;
    }
    async function restInsert(table, row) {
      const response = await fetch(`${supabaseUrl}/rest/v1/${table}`, {
        method: "POST", headers: { ...baseHeaders, Prefer: "return=representation" }, body: JSON.stringify(row), signal: AbortSignal.timeout(10000)
      });
      const raw = await response.text();
      let data; try { data = raw ? JSON.parse(raw) : []; } catch { data = []; }
      if (!response.ok) { const error = new Error("Could not save Golden Surprise record."); error.status = response.status; error.raw = raw; console.error("Golden Surprise database insert failed", table, response.status, raw); throw error; }
      return Array.isArray(data) ? data[0] : data;
    }
    async function restDelete(table, params) {
      const url = new URL(`${supabaseUrl}/rest/v1/${table}`); url.search = new URLSearchParams(params).toString();
      await fetch(url, { method: "DELETE", headers: baseHeaders, signal: AbortSignal.timeout(10000) });
    }
    async function restUpdate(table, params, row) {
      const url = new URL(`${supabaseUrl}/rest/v1/${table}`); url.search = new URLSearchParams(params).toString();
      const response = await fetch(url, { method: "PATCH", headers: { ...baseHeaders, Prefer: "return=representation" }, body: JSON.stringify(row), signal: AbortSignal.timeout(10000) });
      const raw = await response.text(); let data; try { data = raw ? JSON.parse(raw) : []; } catch { data = []; }
      if (!response.ok) { const error = new Error("Could not update quiz question."); error.status = response.status; error.raw = raw; throw error; }
      return Array.isArray(data) ? data[0] : data;
    }
    async function getDailyQuiz(date) {
      const saved = await restGet("quiz_daily_questions", { select: "quiz_date,question,options,correct_index,source_question_id", quiz_date: `eq.${date}`, limit: "1" });
      if (saved[0]) return { question: saved[0].question, options: saved[0].options, answer: Number(saved[0].correct_index) };
      let active = await restGet("quiz_questions", { select: "id,question,options,correct_index,is_active,created_at", is_active: "eq.true", order: "created_at.asc", limit: "300" });
      if (!active.length) {
        // If the admin has not supplied questions, seed the bank from the built-in safe fallback set.
        const allRows = await restGet("quiz_questions", { select: "id,question,is_active", limit: "500" });
        for (const fallback of QUIZZES) {
          const old = allRows.find(row => String(row.question).trim().toLowerCase() === fallback.question.toLowerCase());
          if (!old) await restInsert("quiz_questions", { question: fallback.question, options: fallback.options, correct_index: fallback.answer, is_active: true });
          else if (!old.is_active) await restUpdate("quiz_questions", { id: `eq.${old.id}` }, { is_active: true, updated_at: new Date().toISOString() });
        }
        active = await restGet("quiz_questions", { select: "id,question,options,correct_index,is_active,created_at", is_active: "eq.true", order: "created_at.asc", limit: "300" });
      }
      if (!active.length) throw new Error("No quiz questions could be loaded or generated.");
      const day = Math.floor(Date.parse(`${date}T00:00:00Z`) / 86400000);
      const chosen = active[((day % active.length) + active.length) % active.length];
      const daily = { quiz_date: date, question: chosen.question, options: chosen.options, correct_index: Number(chosen.correct_index), source_question_id: chosen.id || null };
      try { await restInsert("quiz_daily_questions", daily); }
      catch (error) {
        // Concurrent requests can race to create the same day's question; read the winner.
        const raced = await restGet("quiz_daily_questions", { select: "quiz_date,question,options,correct_index", quiz_date: `eq.${date}`, limit: "1" });
        if (!raced[0]) throw error;
        return { question: raced[0].question, options: raced[0].options, answer: Number(raced[0].correct_index) };
      }
      return { question: daily.question, options: daily.options, answer: daily.correct_index };
    }

    const today = dateInIndia();
    const existingClaimRows = await restGet("golden_coupon_claims", { select: "user_id,coupon_code,claimed_at", user_id: `eq.${userId}`, limit: "1" });
    const existingClaim = existingClaimRows[0] || null;
    const existingRedemptionRows = existingClaim ? await restGet("golden_coupon_redemptions", { select: "user_id,coupon_code,order_id,redeemed_at", user_id: `eq.${userId}`, limit: "1" }) : [];
    const existingRedemption = existingRedemptionRows[0] || null;
    if (action === "redeem") {
      const code = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
      if (!/^GOLD-[A-F0-9]{12}$/.test(code)) return send(res, 400, { error: "That is not a Golden Surprise reward code." });
      if (!existingClaim || existingClaim.coupon_code !== code) return send(res, 403, { error: "This Golden Surprise code is not assigned to your account." });
      if (existingRedemption) return send(res, 409, { error: "Your Golden Surprise reward has already been used for an order request." });
      const orderId = typeof body.order_id === "string" && /^[A-Za-z0-9_-]{3,40}$/.test(body.order_id) ? body.order_id : null;
      try {
        await restInsert("golden_coupon_redemptions", { user_id: userId, coupon_code: code, order_id: orderId });
      } catch (error) {
        if (error.status === 409 || error.status === 400) return send(res, 409, { error: "Your Golden Surprise reward has already been used for an order request." });
        throw error;
      }
      return send(res, 200, { redeemed: true, message: "Golden Surprise reward recorded for this order request." });
    }

    const attempts = await restGet("golden_quiz_attempts", { select: "user_id,quiz_date,answer_correct,coupon_code,attempted_at", user_id: `eq.${userId}`, quiz_date: `eq.${today}`, limit: "1" });
    const priorAttempt = attempts[0] || null;
    if (action === "question") {
      if (existingRedemption) return send(res, 200, { alreadyWon: true, alreadyRedeemed: true, message: "This account has already used its Golden Surprise reward for an order request." });
      if (existingClaim) return send(res, 200, { alreadyWon: true, coupon_code: existingClaim.coupon_code, message: "This account has already claimed its Golden Surprise coupon." });
      if (priorAttempt) return send(res, 200, { attempted: true, correct: !!priorAttempt.answer_correct, coupon_code: priorAttempt.coupon_code || null });
      const quiz = await getDailyQuiz(today);
      return send(res, 200, { date: today, question: quiz.question, options: quiz.options });
    }

    if (existingRedemption) return send(res, 200, { alreadyWon: true, alreadyRedeemed: true, message: "This account has already used its Golden Surprise reward for an order request." });
    if (priorAttempt) return send(res, 200, { attempted: true, correct: !!priorAttempt.answer_correct, coupon_code: priorAttempt.coupon_code || null, message: "Today's attempt has already been recorded." });
    if (existingClaim) return send(res, 200, { alreadyWon: true, coupon_code: existingClaim.coupon_code });
    if (!Number.isInteger(body.answer) || body.answer < 0 || body.answer > 3) return send(res, 400, { error: "Choose one answer from today's quiz." });

    const quiz = await getDailyQuiz(today);
    if (body.answer !== quiz.answer) {
      await restInsert("golden_quiz_attempts", { user_id: userId, quiz_date: today, answer_correct: false, coupon_code: null });
      return send(res, 200, { correct: false, attempted: true, message: "Not quite. Try tomorrow's quiz." });
    }

    const now = Date.now();
    const couponRows = await restGet("coupon_codes", {
      select: "id,code,discount_percent,min_order_amount,max_discount_amount,starts_at,expires_at,is_active",
      is_active: "eq.true", discount_percent: "lt.30", order: "created_at.desc", limit: "200"
    });
    const eligible = couponRows.filter(c => {
      const pct = Number(c.discount_percent);
      return c.is_active === true && Number.isFinite(pct) && pct > 0 && pct < 30 &&
        (!c.starts_at || Date.parse(c.starts_at) <= now) && (!c.expires_at || Date.parse(c.expires_at) > now) &&
        !String(c.code || "").startsWith("GOLD-");
    });
    if (!eligible.length) {
      await restInsert("golden_quiz_attempts", { user_id: userId, quiz_date: today, answer_correct: true, coupon_code: null });
      return send(res, 200, { correct: true, attempted: true, noEligibleCoupon: true, message: "Correct answer, but no eligible coupon is available today." });
    }

    const source = eligible[crypto.randomInt(eligible.length)];
    const code = "GOLD-" + crypto.randomBytes(6).toString("hex").toUpperCase();
    const generated = await restInsert("coupon_codes", {
      code,
      discount_percent: Number(source.discount_percent),
      min_order_amount: Number(source.min_order_amount || 0),
      max_discount_amount: source.max_discount_amount === null || source.max_discount_amount === undefined ? null : Number(source.max_discount_amount),
      starts_at: new Date().toISOString(),
      expires_at: source.expires_at || null,
      is_active: true,
      created_by: null
    });
    try {
      await restInsert("golden_coupon_claims", { user_id: userId, coupon_code: code, coupon_id: generated.id });
    } catch (error) {
      await restDelete("coupon_codes", { id: `eq.${generated.id}` });
      if (error.status === 409 || error.status === 400) {
        const claimNow = await restGet("golden_coupon_claims", { select: "coupon_code", user_id: `eq.${userId}`, limit: "1" });
        if (claimNow[0]) return send(res, 200, { alreadyWon: true, coupon_code: claimNow[0].coupon_code });
      }
      throw error;
    }
    try { await restInsert("golden_quiz_attempts", { user_id: userId, quiz_date: today, answer_correct: true, coupon_code: code }); }
    catch (error) { console.error("Quiz attempt record could not be saved after coupon claim", error); }
    return send(res, 200, { correct: true, attempted: true, coupon_code: code, discount_percent: Number(source.discount_percent), message: "Golden Surprise unlocked." });
  } catch (error) {
    console.error("Golden Surprise error:", error);
    return send(res, 500, { error: error.message || "An unexpected Golden Surprise error occurred." });
  }
};
