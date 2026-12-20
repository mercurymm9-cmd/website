import admin from "firebase-admin";
import Razorpay from "razorpay";

const ALLOWED_ORIGINS = new Set([
  "https://events.mercurymarketingmedia.co.in",
  "https://mercurymarketingmedia.co.in",
  "https://mercurymarketingmedia-events.web.app",
  "https://mercurymarketingmedia-123.web.app",
  "http://localhost:3000",
  "http://localhost:5000",
  "http://localhost:5500"
]);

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

export function setCors(res, req) {
  const origin = req?.headers?.origin || "";
  if (ALLOWED_ORIGINS.has(origin) || /^https:\/\/[a-z0-9-]+\.mercurymarketingmedia\.co\.in$/i.test(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  } else if (!origin) {
    res.setHeader("Access-Control-Allow-Origin", "https://events.mercurymarketingmedia.co.in");
  } else {
    res.setHeader("Access-Control-Allow-Origin", "https://events.mercurymarketingmedia.co.in");
  }
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

export function sanitizeCustomer(raw) {
  const name = String(raw?.name || "").trim().slice(0, 100);
  const phone = String(raw?.phone || "").trim().slice(0, 20);
  const email = String(raw?.email || "").trim().slice(0, 120);
  if (!name || !phone || !email) {
    throw new Error("Customer name, phone, and email are required");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Please enter a valid email address");
  }
  if (phone.replace(/\D/g, "").length < 7) {
    throw new Error("Please enter a valid phone / WhatsApp number");
  }
  return { name, phone, email };
}

export async function calculateOrder(db, { eventId, slotId, items, couponCode }) {
  const cleanEventId = String(eventId || "").trim();
  if (!cleanEventId || !Array.isArray(items) || !items.length) {
    throw new Error("Select at least one ticket");
  }

  const [eventSnap, settingsSnap] = await Promise.all([
    db.collection("event_items").doc(cleanEventId).get(),
    db.collection("event_settings").doc("config").get()
  ]);

  if (!eventSnap.exists) throw new Error("Event not found");
  const event = eventSnap.data();
  if (event.active === false) throw new Error("This event is not active");
  if (event.soldOut === true) throw new Error("This event is sold out");

  const settings = settingsSnap.exists ? settingsSnap.data() : {};
  const platformFeePct = Math.max(0, Math.min(50, Number(settings.platformFeePct ?? 2)));
  const gstPct = Math.max(0, Math.min(50, Number(settings.gstPct ?? 18)));
  const gstMode = settings.gstMode === "total" ? "total" : "fee";

  const tiers = Array.isArray(event.tiers) ? event.tiers : [];
  const slots = Array.isArray(event.slots) ? event.slots : [];
  let selectedSlot = null;
  if (slots.length) {
    selectedSlot = slots.find((s) => (s.id || s.label) === slotId) || slots[0];
    if (selectedSlot.soldOut === true) {
      throw new Error(`Slot is sold out: ${selectedSlot.label}`);
    }
  }

  let subtotal = 0;
  let totalTickets = 0;
  const lineItems = [];

  for (const reqItem of items) {
    const qty = Math.floor(Number(reqItem?.qty || 0));
    if (qty <= 0) continue;
    if (qty > 25) throw new Error("Maximum 25 passes per tier in a single order");
    const tier = tiers.find((t) => (t.id || t.name) === reqItem.tierId || t.name === reqItem.tierId);
    if (!tier) throw new Error(`Invalid ticket tier: ${reqItem.tierId}`);
    if (tier.soldOut === true) throw new Error(`${tier.name} is sold out`);
    const remaining = Math.max(0, Number(tier.capacity || 0) - Number(tier.sold || 0));
    if (qty > remaining) {
      throw new Error(`Only ${remaining} ticket(s) left for ${tier.name}`);
    }
    const price = Math.max(0, Number(tier.price || 0));
    subtotal += price * qty;
    totalTickets += qty;
    lineItems.push({ tierId: tier.id || tier.name, name: tier.name, price, qty });
  }

  if (!lineItems.length) throw new Error("Select at least one ticket");
  if (totalTickets > 50) throw new Error("Maximum 50 passes per order");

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
    if (c.eventId && c.eventId !== "ALL" && c.eventId !== cleanEventId) {
      throw new Error("Coupon is not valid for this event");
    }
    const val = Math.max(0, Number(c.discountValue || 0));
    discount = c.discountType === "flat" ? val : (subtotal * Math.min(100, val)) / 100;
    discount = Math.min(subtotal, Math.round(discount * 100) / 100);
    appliedCoupon = {
      code,
      influencerName: c.influencerName || "",
      commissionPct: Math.max(0, Math.min(100, Number(c.commissionPct || 0)))
    };
  }

  const netAmount = Math.max(0, subtotal - discount);
  const platformFee = Math.round(((netAmount * platformFeePct) / 100) * 100) / 100;
  const gstBase = gstMode === "total" ? netAmount + platformFee : platformFee;
  const gst = Math.round(((gstBase * gstPct) / 100) * 100) / 100;
  const total = Math.round((netAmount + platformFee + gst) * 100) / 100;

  return {
    eventId: cleanEventId,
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
