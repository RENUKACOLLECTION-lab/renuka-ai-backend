const ALLOWED_ORIGINS = new Set([
  "https://renukacollection-lab.github.io",
  "https://dalalraghavmukesh-create.github.io"
]);

function send(res, status, data) {
  return res.status(status).json(data);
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

  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return send(res, 403, { error: "Origin not allowed." });
  }
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return send(res, 405, { error: "Use POST." });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    return send(res, 500, { error: "Coupon validation is not configured on the server." });
  }

  try {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return send(res, 400, { error: "Request body must be a JSON object." });
    }

    const code = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
    if (!/^[A-Z0-9_-]{3,30}$/.test(code)) {
      return send(res, 400, { error: "Enter a valid coupon code." });
    }
    let goldenUserId = null;
    if (code.startsWith("GOLD-")) {
      const tokenMatch = String(req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
      if (!tokenMatch) return send(res, 401, { error: "Sign in to the customer account that won this Golden Surprise coupon." });
      const apiKey = process.env.SUPABASE_ANON_KEY || serviceKey;
      const authResponse = await fetch(supabaseUrl.replace(/\/+$/, "") + "/auth/v1/user", {
        headers: { apikey: apiKey, Authorization: "Bearer " + tokenMatch[1] },
        signal: AbortSignal.timeout(10000)
      });
      if (!authResponse.ok) return send(res, 401, { error: "Your customer session expired. Sign in again." });
      const authUser = await authResponse.json();
      if (!authUser || !authUser.id) return send(res, 401, { error: "Could not verify your customer account." });
      goldenUserId = authUser.id;
      const claimUrl = new URL(supabaseUrl.replace(/\/+$/, "") + "/rest/v1/golden_coupon_claims");
      claimUrl.search = new URLSearchParams({ select: "user_id,coupon_code", user_id: "eq." + goldenUserId, coupon_code: "eq." + code, limit: "1" }).toString();
      const claimResponse = await fetch(claimUrl, { headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey }, signal: AbortSignal.timeout(10000) });
      if (!claimResponse.ok) {
        console.error("Golden coupon claim check failed:", claimResponse.status, await claimResponse.text());
        return send(res, 502, { error: "Could not verify this Golden Surprise reward. Please try again." });
      }
      const claimRows = await claimResponse.json();
      if (!Array.isArray(claimRows) || !claimRows.length) return send(res, 403, { error: "This Golden Surprise code belongs to a different account or was not awarded." });
      const redemptionUrl = new URL(supabaseUrl.replace(/\/+$/, "") + "/rest/v1/golden_coupon_redemptions");
      redemptionUrl.search = new URLSearchParams({ select: "user_id", user_id: "eq." + goldenUserId, coupon_code: "eq." + code, limit: "1" }).toString();
      const redemptionResponse = await fetch(redemptionUrl, { headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey }, signal: AbortSignal.timeout(10000) });
      if (!redemptionResponse.ok) return send(res, 502, { error: "Could not check Golden Surprise redemption status." });
      if ((await redemptionResponse.json()).length) return send(res, 400, { error: "This Golden Surprise reward has already been used for an order request." });
    }
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 50) {
      return send(res, 400, { error: "Cart must contain between 1 and 50 product lines." });
    }

    const quantities = new Map();
    for (const item of body.items) {
      if (!item || typeof item.id !== "string" || !item.id.trim() || item.id.length > 100 ||
          !Number.isInteger(item.qty) || item.qty < 1 || item.qty > 99) {
        return send(res, 400, { error: "Cart contains an invalid product or quantity." });
      }
      quantities.set(item.id, (quantities.get(item.id) || 0) + item.qty);
      if (quantities.get(item.id) > 99) {
        return send(res, 400, { error: "Quantity per product cannot exceed 99." });
      }
    }

    const baseUrl = supabaseUrl.replace(/\/+$/, "");
    const headers = { apikey: serviceKey, Authorization: "Bearer " + serviceKey };
    const couponUrl = new URL(baseUrl + "/rest/v1/coupon_codes");
    couponUrl.search = new URLSearchParams({
      select: "code,discount_percent,min_order_amount,max_discount_amount,starts_at,expires_at,is_active",
      code: "eq." + code,
      limit: "1"
    }).toString();
    const couponResponse = await fetch(couponUrl, { headers, signal: AbortSignal.timeout(10000) });
    if (!couponResponse.ok) {
      console.error("Coupon database query failed:", couponResponse.status, await couponResponse.text());
      return send(res, 502, { error: "Could not check coupon right now. Please try again." });
    }
    const coupons = await couponResponse.json();
    const coupon = Array.isArray(coupons) ? coupons[0] : null;
    if (!coupon) return send(res, 404, { error: "Coupon code was not found." });
    if (!coupon.is_active) return send(res, 400, { error: "This coupon is inactive." });

    const now = Date.now();
    if (coupon.starts_at && now < Date.parse(coupon.starts_at)) {
      return send(res, 400, { error: "This coupon is not active yet." });
    }
    if (coupon.expires_at && now > Date.parse(coupon.expires_at)) {
      return send(res, 400, { error: "This coupon has expired." });
    }

    let subtotal = 0;
    for (const [id, qty] of quantities.entries()) {
      const productUrl = new URL(baseUrl + "/rest/v1/products");
      productUrl.search = new URLSearchParams({
        select: "id,name,price,is_active",
        id: "eq." + id,
        is_active: "eq.true",
        limit: "1"
      }).toString();
      const productResponse = await fetch(productUrl, { headers, signal: AbortSignal.timeout(10000) });
      if (!productResponse.ok) {
        console.error("Coupon product lookup failed:", productResponse.status, await productResponse.text());
        return send(res, 502, { error: "Could not verify cart products. Please try again." });
      }
      const rows = await productResponse.json();
      const product = Array.isArray(rows) ? rows[0] : null;
      if (!product || !Number.isFinite(Number(product.price)) || Number(product.price) < 0) {
        return send(res, 400, { error: "A cart product is unavailable in the online catalogue. Refresh the store and try again." });
      }
      subtotal += Number(product.price) * qty;
    }
    subtotal = Math.round((subtotal + Number.EPSILON) * 100) / 100;

    const minimum = Number(coupon.min_order_amount || 0);
    if (subtotal < minimum) {
      return send(res, 400, { error: `This coupon requires a product subtotal of at least ₹${minimum.toFixed(2)}.` });
    }
    const percent = Number(coupon.discount_percent);
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
      return send(res, 500, { error: "This coupon has an invalid discount configuration." });
    }
    if (code.startsWith("GOLD-") && percent >= 30) {
      return send(res, 400, { error: "Golden Surprise coupons must be below 30%." });
    }
    let discount = Math.round((subtotal * percent / 100 + Number.EPSILON) * 100) / 100;
    if (coupon.max_discount_amount !== null && coupon.max_discount_amount !== undefined) {
      discount = Math.min(discount, Number(coupon.max_discount_amount));
    }
    discount = Math.min(subtotal, Math.max(0, discount));
    const discountedSubtotal = Math.round((subtotal - discount + Number.EPSILON) * 100) / 100;

    return send(res, 200, {
      valid: true,
      code: coupon.code,
      discount_percent: percent,
      subtotal,
      discount_amount: discount,
      discounted_subtotal: discountedSubtotal,
      min_order_amount: minimum,
      max_discount_amount: coupon.max_discount_amount === null ? null : Number(coupon.max_discount_amount)
    });
  } catch (error) {
    console.error("Coupon validation error:", error);
    return send(res, 500, { error: "An unexpected coupon validation error occurred." });
  }
};
