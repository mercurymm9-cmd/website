import admin from "firebase-admin";
import Razorpay from "razorpay";

export function getDb() {
  if (!admin.apps.length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!raw) throw new Error("Missing FIREBASE_SERVICE_ACCOUNT_JSON env var");
    admin.initializeApp({
      credential: admin.credential.cert(JSON.parse(raw))
    });
  }
  return admin.firestore();
}

export function getRazorpay() {
  const key_id = process.env.RAZORPAY_KEY_ID;
  const key_secret = process.env.RAZORPAY_KEY_SECRET;
  if (!key_id || !key_secret) throw new Error("Missing RAZORPAY_KEY_ID or RAZORPAY_KEY_SECRET");
  return new Razorpay({ key_id, key_secret });
}

export function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

export async function calculateOrder(db, { eventId, slotId, items, couponCode }) {
  if (!eventId || !Array.isArray(items) || !items.length) {
    throw new Error("Select at least one ticket");
  }

  const [eventSnap, settingsSnap] = await Promise.all([
    db.collection("event_items").doc(eventId).get(),
    db.collection("event_settings").doc("config").get()
  ]);

  if (!eventSnap.exists) throw new Error("Event not found");
  const event = eventSnap.data();
  if (event.active === false) throw new Error("This event is not active");

  const settings = settingsSnap.exists ? settingsSnap.data() : {};
  const platformFeePct = Number(settings.platformFeePct ?? 2);
  const gstPct = Number(settings.gstPct ?? 18);
  const gstMode = settings.gstMode === "total" ? "total" : "fee";

  const tiers = Array.isArray(event.tiers) ? event.tiers : [];
  const slots = Array.isArray(event.slots) ? event.slots : [];
  let selectedSlot = null;
  if (slots.length) {
    selectedSlot = slots.find((s) => (s.id || s.label) === slotId) || slots[0];
  }

  let subtotal = 0;
  let totalTickets = 0;
  const lineItems = [];

  for (const reqItem of items) {
    const qty = Math.floor(Number(reqItem.qty || 0));
    if (qty <= 0) continue;
    const tier = tiers.find((t) => t.id === reqItem.tierId || t.name === reqItem.tierId);
    if (!tier) throw new Error(`Invalid ticket tier: ${reqItem.tierId}`);
    const remaining = Math.max(0, Number(tier.capacity || 0) - Number(tier.sold || 0));
    if (qty > remaining) {
      throw new Error(`Only ${remaining} ticket(s) left for ${tier.name}`);
    }
    const price = Number(tier.price || 0);
    subtotal += price * qty;
    totalTickets += qty;
    lineItems.push({ tierId: tier.id || tier.name, name: tier.name, price, qty });
  }

  if (!lineItems.length) throw new Error("Select at least one ticket");

  if (selectedSlot) {
    const slotLeft = Math.max(0, Number(selectedSlot.capacity || 0) - Number(selectedSlot.sold || 0));
    if (totalTickets > slotLeft) {
      throw new Error(`Only ${slotLeft} pass(es) left for slot: ${selectedSlot.label}`);
    }
  }

  let discount = 0;
  let appliedCoupon = null;
  const code = String(couponCode || "").trim().toUpperCase();
  if (code) {
    const cSnap = await db.collection("event_coupons").doc(code).get();
    if (!cSnap.exists) throw new Error("Invalid coupon code");
    const c = cSnap.data();
    if (c.active === false) throw new Error("Coupon is inactive");
    if (c.expiryDate && new Date(c.expiryDate) < new Date()) throw new Error("Coupon expired");
    if (c.maxUses && Number(c.usedCount || 0) >= Number(c.maxUses)) {
      throw new Error("Coupon usage limit reached");
    }
    if (c.eventId && c.eventId !== "ALL" && c.eventId !== eventId) {
      throw new Error("Coupon is not valid for this event");
    }
    const val = Number(c.discountValue || 0);
    discount = c.discountType === "flat" ? val : (subtotal * val) / 100;
    discount = Math.min(subtotal, Math.round(discount * 100) / 100);
    appliedCoupon = {
      code,
      influencerName: c.influencerName || "",
      commissionPct: Number(c.commissionPct || 0)
    };
  }

  const netAmount = Math.max(0, subtotal - discount);
  const platformFee = Math.round(((netAmount * platformFeePct) / 100) * 100) / 100;
  const gstBase = gstMode === "total" ? netAmount + platformFee : platformFee;
  const gst = Math.round(((gstBase * gstPct) / 100) * 100) / 100;
  const total = Math.round((netAmount + platformFee + gst) * 100) / 100;

  return {
    event,
    selectedSlot,
    lineItems,
    totalTickets,
    appliedCoupon,
    breakdown: {
      subtotal,
      discount,
      netAmount,
      platformFeePct,
      platformFee,
      gstPct,
      gstMode,
      gst,
      total
    }
  };
}
