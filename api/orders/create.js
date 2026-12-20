const ALLOWED_ORIGINS = new Set(["https://renukacollection-lab.github.io", "https://dalalraghavmukesh-create.github.io"]);
function send(res, status, data) { return res.status(status).json(data); }
function round(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }
module.exports = async function handler(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) { res.setHeader("Access-Control-Allow-Origin", origin); res.setHeader("Vary", "Origin"); }
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS"); res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization"); res.setHeader("Cache-Control", "no-store");
  if (origin && !ALLOWED_ORIGINS.has(origin)) return send(res, 403, { error: "Origin not allowed." });
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return send(res, 405, { error: "Use POST." });
  const supabaseUrl = (process.env.SUPABASE_URL || "").replace(/\/+$/, ""); const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY; const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !serviceKey || !anonKey) return send(res, 500, { error: "Order recording is not configured on the server." });
  try {
    const b = req.body;
    if (!b || typeof b !== "object" || Array.isArray(b)) return send(res, 400, { error: "Invalid order request." });
    const name = typeof b.name === "string" ? b.name.trim() : "", phone = typeof b.phone === "string" ? b.phone.trim() : "", address = typeof b.address === "string" ? b.address.trim() : "", pincode = typeof b.pincode === "string" ? b.pincode.trim() : "", note = typeof b.note === "string" ? b.note.trim().slice(0,250) : "";
    if (name.length < 2 || name.length > 80 || !/^[+\d\s()-]{7,18}$/.test(phone) || address.length < 8 || address.length > 400 || !/^\d{6}$/.test(pincode)) return send(res, 400, { error: "Check customer name, phone, address and six-digit PIN code." });
    if (!Array.isArray(b.items) || b.items.length < 1 || b.items.length > 50) return send(res, 400, { error: "The cart must contain 1–50 product lines." });
    const quantities = new Map();
    for (const item of b.items) {
      if (!item || typeof item.id !== "string" || !item.id.trim() || item.id.length > 100 || !Number.isInteger(item.qty) || item.qty < 1 || item.qty > 99) return send(res, 400, { error: "The cart contains an invalid item or quantity." });
      quantities.set(item.id, (quantities.get(item.id) || 0) + item.qty); if (quantities.get(item.id) > 99) return send(res, 400, { error: "Quantity per product cannot exceed 99." });
    }
    const base = supabaseUrl + "/rest/v1/", headers = { apikey: serviceKey, Authorization: "Bearer " + serviceKey };
    const items = []; let subtotal = 0, deliveryChargesTotal = 0;
    for (const [id, qty] of quantities) {
      const q = new URLSearchParams({ select: "id,name,price,delivery_charges,is_active", id: "eq." + id, is_active: "eq.true", limit: "1" });
      const r = await fetch(base + "products?" + q, { headers, signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error("Could not verify catalogue products.");
      const rows = await r.json(), p = rows[0];
      if (!p || !Number.isFinite(Number(p.price)) || Number(p.price) < 0) return send(res, 400, { error: "A product is no longer available. Refresh the catalogue." });
      const price = Number(p.price), deliveryCharges = Number(p.delivery_charges || 0);
      items.push({ id: p.id, name: p.name, price, qty, delivery_charges: deliveryCharges }); subtotal += price * qty; deliveryChargesTotal += deliveryCharges * qty;
    }
    subtotal = round(subtotal); deliveryChargesTotal = round(deliveryChargesTotal);
    let couponCode = typeof b.coupon_code === "string" ? b.coupon_code.trim().toUpperCase() : "", couponDiscount = 0, percent = 0;
    if (couponCode) {
      if (!/^[A-Z0-9_-]{3,30}$/.test(couponCode)) return send(res, 400, { error: "Invalid coupon code." });
      const cq = new URLSearchParams({ select: "code,discount_percent,min_order_amount,max_discount_amount,starts_at,expires_at,is_active", code: "eq." + couponCode, limit: "1" });
      const cr = await fetch(base + "coupon_codes?" + cq, { headers, signal: AbortSignal.timeout(10000) }); if (!cr.ok) throw new Error("Could not verify coupon.");
      const coupon = (await cr.json())[0]; const now = Date.now();
      if (!coupon || !coupon.is_active || (coupon.starts_at && Date.parse(coupon.starts_at) > now) || (coupon.expires_at && Date.parse(coupon.expires_at) <= now)) return send(res, 400, { error: "The coupon is not active or has expired. Recheck it in the cart." });
      percent = Number(coupon.discount_percent); if (!Number.isFinite(percent) || percent <= 0 || percent > 100 || (couponCode.startsWith("GOLD-") && percent >= 30)) return send(res, 400, { error: "The coupon discount is invalid." });
      if (subtotal < Number(coupon.min_order_amount || 0)) return send(res, 400, { error: "The cart does not meet this coupon's minimum subtotal." });
      if (couponCode.startsWith("GOLD-")) {
        const token = String(req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
        if (!token) return send(res, 401, { error: "Sign in to the customer account that earned this Golden Surprise reward." });
        const au = await fetch(supabaseUrl + "/auth/v1/user", { headers: { apikey: anonKey, Authorization: "Bearer " + token[1] }, signal: AbortSignal.timeout(10000) });
        if (!au.ok) return send(res, 401, { error: "Customer session expired. Sign in again." });
        const user = await au.json();
        const claimQ = new URLSearchParams({ select: "user_id", user_id: "eq." + user.id, coupon_code: "eq." + couponCode, limit: "1" });
        const claimR = await fetch(base + "golden_coupon_claims?" + claimQ, { headers, signal: AbortSignal.timeout(10000) });
        if (!claimR.ok || !(await claimR.json()).length) return send(res, 403, { error: "This Golden Surprise code is not assigned to this customer account." });
        const redQ = new URLSearchParams({ select: "user_id", user_id: "eq." + user.id, coupon_code: "eq." + couponCode, limit: "1" });
        const redR = await fetch(base + "golden_coupon_redemptions?" + redQ, { headers, signal: AbortSignal.timeout(10000) });
        if (!redR.ok) throw new Error("Could not check Golden Surprise redemption."); if ((await redR.json()).length) return send(res, 409, { error: "This Golden Surprise reward has already been used." });
      }
      couponDiscount = round(subtotal * percent / 100); if (coupon.max_discount_amount !== null && coupon.max_discount_amount !== undefined) couponDiscount = Math.min(couponDiscount, Number(coupon.max_discount_amount)); couponDiscount = Math.min(subtotal, Math.max(0, couponDiscount));
    }
    const discountedSubtotal = round(subtotal - couponDiscount), grandTotal = round(discountedSubtotal + deliveryChargesTotal);
    const id = "RC" + Date.now().toString(36).toUpperCase() + require("crypto").randomBytes(3).toString("hex").toUpperCase();
    const row = { id, customer_name: name, phone, address, pincode, note, items, subtotal, coupon_code: couponCode || null, coupon_discount: couponDiscount, discounted_subtotal: discountedSubtotal, delivery_charges_total: deliveryChargesTotal, grand_total: grandTotal, status: "Awaiting order confirmation" };
    const saved = await fetch(base + "store_orders", { method: "POST", headers: { ...headers, "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify(row), signal: AbortSignal.timeout(12000) });
    const raw = await saved.text(); if (!saved.ok) { console.error("Order save failed", saved.status, raw); return send(res, 502, { error: "The order could not be recorded. Please try again before sending the WhatsApp request." }); }
    return send(res, 201, { order: { ...row, created_at: new Date().toISOString() } });
  } catch (error) { console.error("Order create error:", error.message); return send(res, 500, { error: "Could not create the order request. Please try again." }); }
};
