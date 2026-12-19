import crypto from "node:crypto";
import admin from "firebase-admin";
import { getDb, setCors, calculateOrder } from "./_lib.js";

export default async function handler(req, res) {
  setCors(res);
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
      customer
    } = req.body || {};

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ error: "Missing Razorpay payment fields" });
    }

    const expected = crypto
      .createHmac("sha256", secret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest("hex");

    if (expected !== razorpay_signature) {
      return res.status(400).json({ error: "Payment signature verification failed" });
    }

    const db = getDb();
    const calc = await calculateOrder(db, { eventId, slotId, items, couponCode });
    const passCode = `MMM-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const bookingRef = db.collection("event_bookings").doc();

    await db.runTransaction(async (tx) => {
      const eventRef = db.collection("event_items").doc(eventId);
      const eventSnap = await tx.get(eventRef);
      if (!eventSnap.exists) throw new Error("Event not found");
      const eventData = eventSnap.data();
      const tiers = [...(eventData.tiers || [])];
      const slots = [...(eventData.slots || [])];

      for (const line of calc.lineItems) {
        const idx = tiers.findIndex((t) => (t.id || t.name) === line.tierId);
        if (idx < 0) throw new Error("Tier missing");
        const remaining = Number(tiers[idx].capacity || 0) - Number(tiers[idx].sold || 0);
        if (line.qty > remaining) throw new Error(`Sold out for ${tiers[idx].name}`);
        tiers[idx] = { ...tiers[idx], sold: Number(tiers[idx].sold || 0) + line.qty };
      }

      if (calc.selectedSlot) {
        const sIdx = slots.findIndex(
          (s) => (s.id || s.label) === (calc.selectedSlot.id || calc.selectedSlot.label)
        );
        if (sIdx >= 0) {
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
        eventId,
        eventTitle: eventData.title || "",
        eventDate: calc.selectedSlot?.date || eventData.date || "",
        eventTime: calc.selectedSlot?.time || eventData.time || "",
        slotLabel: calc.selectedSlot?.label || "",
        eventVenue: eventData.venue || "",
        items: calc.lineItems,
        totalTickets: calc.totalTickets,
        couponCode: calc.appliedCoupon?.code || "",
        influencerName: calc.appliedCoupon?.influencerName || "",
        customer: {
          name: String(customer?.name || "").trim(),
          phone: String(customer?.phone || "").trim(),
          email: String(customer?.email || "").trim()
        },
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
