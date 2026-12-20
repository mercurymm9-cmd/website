export const DEFAULT_EVENT_SETTINGS = {
  brandName: "Mercury Marketing Media",
  brandTagline: "Live Events & Experiences",
  logo: "assets/logo.png",
  color: "#5b10d6",
  heroBadge: "🎉 New Year 2027 Special",
  heroTitle: "Unforgettable Nights & Live Experiences",
  heroSubtext: "Book official passes in seconds, apply influencer promo codes, and get your instant QR entry pass.",
  heroImage: "assets/event-default.jpg",
  platformFeePct: 2,
  gstPct: 18,
  gstMode: "fee", // "fee" = GST on Razorpay/platform fee only | "total" = GST on ticket + fee
  razorpayKeyId: "",
  vercelApiUrl: "https://website-vercel-api.vercel.app",
  whatsapp: "919490957769",
  supportPhone: "+91 94909 57769",
  email: "mercurymarketingmedia9@gmail.com",
  instagram: "",
  facebook: "",
  youtube: "",
  twitter: "",
  website: "https://mercurymarketingmedia.co.in/",
  cloudinaryCloudName: "wvhajo3x",
  cloudinaryUploadPreset: "ml_default"
};

export const SAMPLE_EVENTS = [
  {
    id: "ny-bash-2027",
    title: "Mercury New Year Eve Bash 2027",
    category: "New Year Party",
    subtitle: "Live DJ, Neon Countdown, Food & Unlimited Entertainment",
    description: "Celebrate New Year 2027 with live DJ sets, laser light show, unlimited starters, photo booth, and midnight fireworks.",
    date: "2026-12-31",
    startTime: "20:00",
    time: "8:00 PM Onwards",
    venue: "Grand Arena Convention, Siddipet",
    mapLink: "https://www.google.com/maps/search/?api=1&query=Siddipet,+Telangana",
    image: "assets/event-default.jpg",
    active: true,
    featured: true,
    slots: [
      { id: "dec31-eve", label: "Dec 31 · 8:00 PM - 1:00 AM", date: "2026-12-31", time: "8:00 PM - 1:00 AM", capacity: 300, sold: 0 },
      { id: "jan1-eve", label: "Jan 1 · 6:00 PM - 11:00 PM", date: "2027-01-01", time: "6:00 PM - 11:00 PM", capacity: 200, sold: 0 }
    ],
    tiers: [
      { id: "early-bird", name: "Early Bird Pass", price: 499, capacity: 150, sold: 0 },
      { id: "stag", name: "Stag Entry", price: 799, capacity: 200, sold: 0 },
      { id: "couple", name: "Couple Pass", price: 1399, capacity: 100, sold: 0 },
      { id: "vip", name: "VIP Lounge Pass", price: 2499, capacity: 50, sold: 0 }
    ]
  }
];

export const SAMPLE_SPONSORS = [
  { id: "sp-1", name: "Mercury Marketing Media", logo: "assets/logo.png", link: "https://mercurymarketingmedia.co.in/" }
];

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
}

export function resolveImg(v, opts = {}) {
  if (!v) return "";
  if (/^https?:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\//i.test(v) && !/\.svg(\?|$)/i.test(v)) {
    const w = opts.thumb ? 240 : 1200;
    const transform = `f_auto,q_auto:good,c_limit,w_${w}`;
    if (!/\/image\/upload\/[^/]*f_auto/i.test(v)) {
      return v.replace(/(\/image\/upload\/)/i, `$1${transform}/`);
    }
  }
  return v;
}

export function computeBreakdown({ tiers = [], cart = {}, coupon = null, settings = DEFAULT_EVENT_SETTINGS }) {
  let subtotal = 0;
  let totalTickets = 0;
  const lineItems = [];

  for (const t of tiers) {
    const id = t.id || t.name;
    const qty = Math.max(0, Math.floor(Number(cart[id] || 0)));
    if (!qty) continue;
    const price = Number(t.price || 0);
    subtotal += price * qty;
    totalTickets += qty;
    lineItems.push({ tierId: id, name: t.name, price, qty });
  }

  let discount = 0;
  if (coupon && subtotal > 0) {
    const val = Number(coupon.discountValue || 0);
    discount = coupon.discountType === "flat" ? val : (subtotal * val) / 100;
    discount = Math.min(subtotal, Math.round(discount * 100) / 100);
  }

  const netAmount = Math.max(0, subtotal - discount);
  const platformFeePct = Number(settings.platformFeePct ?? 2);
  const gstPct = Number(settings.gstPct ?? 18);
  const gstMode = settings.gstMode === "total" ? "total" : "fee";

  const platformFee = Math.round(((netAmount * platformFeePct) / 100) * 100) / 100;
  const gstBase = gstMode === "total" ? netAmount + platformFee : platformFee;
  const gst = Math.round(((gstBase * gstPct) / 100) * 100) / 100;
  const total = Math.round((netAmount + platformFee + gst) * 100) / 100;

  return {
    lineItems,
    totalTickets,
    subtotal,
    discount,
    netAmount,
    platformFeePct,
    platformFee,
    gstPct,
    gstMode,
    gst,
    total
  };
}
