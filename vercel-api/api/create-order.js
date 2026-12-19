import { getDb, getRazorpay, setCors, calculateOrder } from "./_lib.js";

export default async function handler(req, res) {
  setCors(res);
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    const db = getDb();
    const rzp = getRazorpay();
    const { eventId, slotId, items, couponCode, customer } = req.body || {};

    if (!customer?.name || !customer?.phone || !customer?.email) {
      return res.status(400).json({ error: "Customer name, phone, and email are required" });
    }

    const calc = await calculateOrder(db, { eventId, slotId, items, couponCode });
    const amountPaise = Math.max(100, Math.round(calc.breakdown.total * 100));

    const order = await rzp.orders.create({
      amount: amountPaise,
      currency: "INR",
      receipt: `mmm_${Date.now()}`,
      notes: {
        eventId,
        couponCode: calc.appliedCoupon?.code || "",
        customerEmail: customer.email
      }
    });

    return res.status(200).json({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId: process.env.RAZORPAY_KEY_ID,
      breakdown: calc.breakdown
    });
  } catch (err) {
    return res.status(400).json({ error: err.message || "Order creation failed" });
  }
}
