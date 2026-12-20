const ALLOWED_ORIGINS = new Set([
  "https://renukacollection-lab.github.io",
  "https://dalalraghavmukesh-create.github.io"
]);
function send(res, status, data) { return res.status(status).json(data); }
function baseHeaders(key) { return { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" }; }
async function rest(url, key, options={}) {
  const response = await fetch(url, { ...options, headers: { ...baseHeaders(key), ...(options.headers||{}) }, signal: AbortSignal.timeout(12000) });
  const raw = await response.text(); let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  if (!response.ok) { const e = new Error("Database operation failed."); e.status = response.status; e.details = data; throw e; }
  return data;
}
module.exports = async function handler(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) { res.setHeader("Access-Control-Allow-Origin", origin); res.setHeader("Vary", "Origin"); }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Cache-Control", "no-store");
  if (origin && !ALLOWED_ORIGINS.has(origin)) return send(res, 403, { error: "Origin not allowed." });
  if (req.method === "OPTIONS") return res.status(204).end();
  if (!["GET", "POST", "PATCH", "DELETE"].includes(req.method)) return send(res, 405, { error: "Method not allowed." });
  const supabaseUrl = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !serviceKey || !anonKey) return send(res, 500, { error: "Admin API is not configured." });
  const match = String(req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
  if (!match) return send(res, 401, { error: "Sign in as an authorized administrator." });
  try {
    const auth = await fetch(supabaseUrl + "/auth/v1/user", { headers: { apikey: anonKey, Authorization: "Bearer " + match[1] }, signal: AbortSignal.timeout(10000) });
    if (!auth.ok) return send(res, 401, { error: "Your session expired. Sign in again." });
    const user = await auth.json();
    if (!user || !user.id) return send(res, 401, { error: "Could not verify your session." });
    const adminRows = await rest(supabaseUrl + "/rest/v1/admin_users?" + new URLSearchParams({ select: "user_id", user_id: "eq." + user.id, limit: "1" }), serviceKey);
    if (!Array.isArray(adminRows) || !adminRows.length) return send(res, 403, { error: "This account is not authorized for store administration." });

    const base = supabaseUrl + "/rest/v1/";
    const resource = req.method === "GET" ? String(req.query?.resource || "") : String(req.body?.resource || "");
    if (resource === "coupons") {
      if (req.method === "GET") {
        const q = new URLSearchParams({ select: "id,code,discount_percent,min_order_amount,max_discount_amount,starts_at,expires_at,is_active,created_at", order: "created_at.desc", limit: "300" });
        return send(res, 200, { coupons: await rest(base + "coupon_codes?" + q, serviceKey) || [] });
      }
      const b = req.body || {};
      if (req.method === "DELETE") {
        const id = typeof b.id === "string" ? b.id : "";
        if (!id || id.length > 100) return send(res, 400, { error: "Invalid coupon ID." });
        await rest(base + "coupon_codes?id=eq." + encodeURIComponent(id), serviceKey, { method: "DELETE" });
        return send(res, 200, { deleted: true });
      }
      if (!["POST", "PATCH"].includes(req.method)) return send(res, 405, { error: "Use GET, POST, PATCH or DELETE for coupons." });
      const code = typeof b.code === "string" ? b.code.trim().toUpperCase() : "";
      const percent = Number(b.discount_percent), minimum = Number(b.min_order_amount || 0);
      const max = b.max_discount_amount === null || b.max_discount_amount === undefined || b.max_discount_amount === "" ? null : Number(b.max_discount_amount);
      const starts = b.starts_at || null, expires = b.expires_at || null;
      if (!/^[A-Z0-9_-]{3,30}$/.test(code) || !Number.isFinite(percent) || percent <= 0 || percent > 100 || !Number.isFinite(minimum) || minimum < 0 || (max !== null && (!Number.isFinite(max) || max <= 0))) return send(res, 400, { error: "Check coupon code, percent and minimum/maximum amounts." });
      if (starts && !Number.isFinite(Date.parse(starts)) || expires && !Number.isFinite(Date.parse(expires)) || starts && expires && Date.parse(expires) <= Date.parse(starts)) return send(res, 400, { error: "Check coupon start and expiry dates." });
      const row = { discount_percent: percent, min_order_amount: minimum, max_discount_amount: max, starts_at: starts, expires_at: expires, is_active: b.is_active !== false };
      let result;
      if (req.method === "POST") {
        row.code = code; row.created_by = user.id;
        result = await rest(base + "coupon_codes", serviceKey, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) });
      } else {
        const id = typeof b.id === "string" ? b.id : "";
        if (!id || id.length > 100) return send(res, 400, { error: "Invalid coupon ID." });
        result = await rest(base + "coupon_codes?id=eq." + encodeURIComponent(id), serviceKey, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) });
      }
      return send(res, 200, { coupon: Array.isArray(result) ? result[0] : result });
    }
    if (resource === "orders") {
      if (req.method === "GET") {
        const q = new URLSearchParams({ select: "id,created_at,updated_at,customer_name,phone,address,pincode,note,items,subtotal,coupon_code,coupon_discount,discounted_subtotal,delivery_charges_total,grand_total,status,tracking_number,carrier,dispatch_date", order: "created_at.desc", limit: "200" });
        if (req.query?.id) q.set("id", "eq." + String(req.query.id).slice(0,40));
        if (req.query?.phone) q.set("phone", "ilike.*" + String(req.query.phone).replace(/[^+\d\s()-]/g, "").slice(0,20) + "*");
        return send(res, 200, { orders: await rest(base + "store_orders?" + q, serviceKey) || [] });
      }
      if (req.method === "PATCH") {
        const b = req.body || {}; const id = typeof b.id === "string" ? b.id : "";
        const allowed = ["Awaiting order confirmation", "Payment Pending", "Paid", "Dispatched", "Delivered", "Cancelled"];
        if (!/^RC[A-Z0-9_-]{5,38}$/.test(id) || !allowed.includes(b.status)) return send(res, 400, { error: "Provide a valid order ID and status." });
        const patch = { status: b.status, updated_at: new Date().toISOString() };
        if (b.tracking_number !== undefined) patch.tracking_number = String(b.tracking_number).trim().slice(0,100) || null;
        if (b.carrier !== undefined) patch.carrier = String(b.carrier).trim().slice(0,100) || null;
        if (b.dispatch_date !== undefined) patch.dispatch_date = b.dispatch_date || null;
        const rows = await rest(base + "store_orders?id=eq." + encodeURIComponent(id), serviceKey, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(patch) });
        return send(res, 200, { order: Array.isArray(rows) ? rows[0] : rows });
      }
      return send(res, 405, { error: "Use GET or PATCH for orders." });
    }
    if (resource === "quiz") {
      if (req.method === "GET") {
        const rows = await rest(base + "quiz_questions?" + new URLSearchParams({ select: "id,question,options,correct_index,is_active,created_at,updated_at", order: "created_at.desc", limit: "300" }), serviceKey);
        return send(res, 200, { questions: rows || [] });
      }
      if (!["POST", "PATCH", "DELETE"].includes(req.method)) return send(res, 405, { error: "Use GET, POST, PATCH or DELETE for quiz questions." });
      const b = req.body || {};
      if (req.method === "DELETE") {
        if (!/^[0-9a-f-]{36}$/i.test(String(b.id || ""))) return send(res, 400, { error: "Invalid question ID." });
        await rest(base + "quiz_questions?id=eq." + encodeURIComponent(b.id), serviceKey, { method: "DELETE" });
        return send(res, 200, { deleted: true });
      }
      const question = typeof b.question === "string" ? b.question.trim() : "";
      const options = Array.isArray(b.options) ? b.options.map(x => String(x).trim()) : [];
      const answer = Number(b.correct_index);
      if (question.length < 8 || question.length > 300 || options.length !== 4 || options.some(x => !x || x.length > 120) || new Set(options).size !== 4 || !Number.isInteger(answer) || answer < 0 || answer > 3) return send(res, 400, { error: "A question needs text and four different answer options, with one correct answer selected." });
      const row = { question, options, correct_index: answer, is_active: b.is_active !== false, updated_at: new Date().toISOString() };
      let result;
      if (req.method === "POST") result = await rest(base + "quiz_questions", serviceKey, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) });
      else {
        if (!/^[0-9a-f-]{36}$/i.test(String(b.id || ""))) return send(res, 400, { error: "Invalid question ID." });
        result = await rest(base + "quiz_questions?id=eq." + encodeURIComponent(b.id), serviceKey, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) });
      }
      return send(res, 200, { question: Array.isArray(result) ? result[0] : result });
    }
    return send(res, 400, { error: "Unknown admin resource." });
  } catch (error) {
    console.error("Admin management API error:", error.status || "", error.details || error.message);
    return send(res, 500, { error: "The admin operation failed. Check the database migration and server logs." });
  }
};
