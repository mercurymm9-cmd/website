import crypto from "node:crypto";
import admin from "firebase-admin";
import { getDb, getRazorpay, setCors, sanitizeCustomer, calculateOrder } from "./_lib.js";

function timingSafeHexEqual(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export default async function handler(req, res) {
  setCors(res, req);
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    const secret = process.env.RAZORPAY_KEY_SECRET;
    if (!secret) throw new Error("Missing RAZORPAY_KEY_SECRET");

    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      eventId,
      slotId,
      items,
      couponCode,
      customer: rawCustomer
    } = req.body || {};

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ error: "Missing Razorpay payment fields" });
    }

    const expected = crypto
      .createHmac("sha256", secret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest("hex");

    if (!timingSafeHexEqual(expected, razorpay_signature)) {
      return res.status(400).json({ error: "Payment signature verification failed" });
    }

    const db = getDb();
    // Idempotency: deterministic doc ID prevents duplicate passes / double inventory decrement on retries
    const safePayId = String(razorpay_payment_id).replace(/[^a-zA-Z0-9_-]/g, "");
    const bookingRef = db.collection("event_bookings").doc(`bk_${safePayId}`);
    const existingSnap = await bookingRef.get();
    if (existingSnap.exists) {
      const ex = existingSnap.data();
      return res.status(200).json({
        ok: true,
        bookingId: bookingRef.id,
        passCode: ex.passCode,
        idempotent: true
      });
    }

    const customer = sanitizeCustomer(rawCustomer);
    const calc = await calculateOrder(db, { eventId, slotId, items, couponCode });
    const expectedPaise = Math.max(100, Math.round(calc.breakdown.total * 100));

    // Verify order amount & eventId against Razorpay's server so payloads can't be tampered
    const rzp = getRazorpay();
    const order = await rzp.orders.fetch(String(razorpay_order_id));
    if (!order || order.id !== razorpay_order_id) {
      throw new Error("Could not verify Razorpay order");
    }
    if (Number(order.amount) !== expectedPaise) {
      throw new Error("Paid amount does not match selected tickets");
    }
    if (order.notes?.eventId && order.notes.eventId !== calc.eventId) {
      throw new Error("Order event mismatch");
    }

    const passCode = `MMM-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

    await db.runTransaction(async (tx) => {
      const dupeCheck = await tx.get(bookingRef);
      if (dupeCheck.exists) return;

      const eventRef = db.collection("event_items").doc(calc.eventId);
      const eventSnap = await tx.get(eventRef);
      if (!eventSnap.exists) throw new Error("Event not found");
      const eventData = eventSnap.data();
      if (eventData.active === false) throw new Error("Event is not active");
      if (eventData.soldOut === true) throw new Error("Event is sold out");

      const tiers = [...(eventData.tiers || [])];
      const slots = [...(eventData.slots || [])];

      for (const line of calc.lineItems) {
        const idx = tiers.findIndex((t) => (t.id || t.name) === line.tierId);
        if (idx < 0) throw new Error("Tier missing");
        if (tiers[idx].soldOut === true) throw new Error(`Sold out for ${tiers[idx].name}`);
        const remaining = Number(tiers[idx].capacity || 0) - Number(tiers[idx].sold || 0);
        if (line.qty > remaining) throw new Error(`Sold out for ${tiers[idx].name}`);
        tiers[idx] = { ...tiers[idx], sold: Number(tiers[idx].sold || 0) + line.qty };
      }

      if (calc.selectedSlot) {
        const sIdx = slots.findIndex(
          (s) => (s.id || s.label) === (calc.selectedSlot.id || calc.selectedSlot.label)
        );
        if (sIdx >= 0) {
          if (slots[sIdx].soldOut === true) throw new Error(`Slot sold out: ${slots[sIdx].label}`);
          const sLeft = Number(slots[sIdx].capacity || 0) - Number(slots[sIdx].sold || 0);
          if (calc.totalTickets > sLeft) throw new Error(`Slot sold out: ${slots[sIdx].label}`);
          slots[sIdx] = { ...slots[sIdx], sold: Number(slots[sIdx].sold || 0) + calc.totalTickets };
        }
      }
      tx.update(eventRef, { tiers, slots });

      if (calc.appliedCoupon?.code) {
        const cRef = db.collection("event_coupons").doc(calc.appliedCoupon.code);
        tx.update(cRef, {
          usedCount: admin.firestore.FieldValue.increment(1),
          ticketsSold: admin.firestore.FieldValue.increment(calc.totalTickets),
          revenue: admin.firestore.FieldValue.increment(calc.breakdown.netAmount)
        });
      }

      tx.set(bookingRef, {
        passCode,
        eventId: calc.eventId,
        eventTitle: eventData.title || "",
        eventDate: calc.selectedSlot?.date || eventData.date || "",
        eventTime: calc.selectedSlot?.time || eventData.time || "",
        slotLabel: calc.selectedSlot?.label || "",
        eventVenue: eventData.venue || "",
        items: calc.lineItems,
        totalTickets: calc.totalTickets,
        couponCode: calc.appliedCoupon?.code || "",
        influencerName: calc.appliedCoupon?.influencerName || "",
        customer,
        breakdown: calc.breakdown,
        razorpayOrderId: razorpay_order_id,
        razorpayPaymentId: razorpay_payment_id,
        status: "paid",
        checkedIn: false,
        checkedInAt: null,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
    });

    return res.status(200).json({
      ok: true,
      bookingId: bookingRef.id,
      passCode
    });
  } catch (err) {
    return res.status(400).json({ error: err.message || "Payment verification failed" });
  }
}
