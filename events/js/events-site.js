import {
  doc,
  getDoc,
  collection,
  getDocs,
  query,
  orderBy
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import { db } from "./events-config.js?v=3";
import {
  DEFAULT_EVENT_SETTINGS,
  SAMPLE_EVENTS,
  SAMPLE_SPONSORS,
  esc,
  resolveImg,
  computeBreakdown
} from "./events-defaults.js?v=3";

const $ = (s) => document.querySelector(s);

let S = { ...DEFAULT_EVENT_SETTINGS };
let events = [...SAMPLE_EVENTS];
let sponsors = [...SAMPLE_SPONSORS];

let activeEvent = null;
let cart = {};
let appliedCoupon = null;
let couponMsg = "";
let couponErr = "";
let bookingErr = "";
let paying = false;

function toast(msg) {
  const el = $("#toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("show"), 3200);
}

const EV_CACHE_KEY = "mmm_events_cache_v1";
const EV_CACHE_TTL_MS = 15 * 1000; // 15 seconds cache so Admin updates appear fast while avoiding rapid F5 reads

async function loadPublicData() {
  try {
    const raw = localStorage.getItem(EV_CACHE_KEY);
    if (raw) {
      const cached = JSON.parse(raw);
      if (cached && Date.now() - Number(cached.ts || 0) < EV_CACHE_TTL_MS) {
        if (cached.S) S = { ...DEFAULT_EVENT_SETTINGS, ...cached.S };
        if (Array.isArray(cached.events)) events = cached.events;
        if (Array.isArray(cached.sponsors)) sponsors = cached.sponsors;
        return;
      }
    }
  } catch {}

  try {
    const [setSnap, evSnap, spSnap] = await Promise.all([
      getDoc(doc(db, "event_settings", "config")),
      getDocs(query(collection(db, "event_items"), orderBy("date", "asc"))).catch(() =>
        getDocs(collection(db, "event_items"))
      ),
      getDocs(collection(db, "event_sponsors"))
    ]);

    if (setSnap.exists()) S = { ...DEFAULT_EVENT_SETTINGS, ...setSnap.data() };
    if (!evSnap.empty) {
      events = evSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((e) => e.active !== false);
    }
    if (!spSnap.empty) {
      sponsors = spSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    }

    try {
      localStorage.setItem(EV_CACHE_KEY, JSON.stringify({ ts: Date.now(), S, events, sponsors }));
    } catch {}
  } catch (err) {
    console.warn("Using default events data:", err);
  }
}

function renderSite() {
  document.documentElement.style.setProperty("--p", S.color || "#5b10d6");
  document.title = `${S.brandName} — Events & Passes`;

  const featured = events.find((e) => e.featured) || events[0];
  const spHtml = sponsors
    .map((sp) => {
      const inner = `${
        sp.logo ? `<img src="${esc(resolveImg(sp.logo, { thumb: true }))}" alt="${esc(sp.name)}">` : ""
      }<span>${esc(sp.name)}</span>`;
      return /^https?:\/\//i.test(sp.link || "")
        ? `<a class="sponsor-pill" href="${esc(sp.link)}" target="_blank" rel="noopener">${inner}</a>`
        : `<span class="sponsor-pill">${inner}</span>`;
    })
    .join("");

  $("#events-root").innerHTML = `
    <header>
      <div class="w head-row">
        <a class="brand" href="/">
          <img src="${esc(resolveImg(S.logo, { thumb: true }))}" alt="${esc(S.brandName)}" />
          <span>${esc(S.brandName)}<small>${esc(S.brandTagline)}</small></span>
        </a>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          <a class="btn alt sm" href="#events-list">All Events</a>
          <button class="btn sm" data-act="find-pass">My Pass</button>
        </div>
      </div>
    </header>

    <section class="hero">
      <div class="w hero-grid">
        <div>
          <span class="tag">${esc(S.heroBadge)}</span>
          <h1>${esc(S.heroTitle)}</h1>
          <p>${esc(S.heroSubtext)}</p>
          <div style="display:flex;gap:10px;flex-wrap:wrap">
            ${
              featured
                ? `<button class="btn" data-book="${esc(featured.id)}">Book Passes Now →</button>`
                : ""
            }
            <a class="btn alt" href="#events-list">Explore Events</a>
          </div>
        </div>
        <div>
          ${
            featured?.image
              ? `<img class="hero-poster" src="${esc(resolveImg(featured.image))}" alt="${esc(
                  featured.title
                )}" />`
              : ""
          }
        </div>
      </div>
    </section>

    ${
      sponsors.length
        ? `<div class="sponsors-band">
            <div class="w sponsors-inner">
              <span class="sponsors-label">Official Sponsors & Partners</span>
              <div class="marquee">
                <div class="marquee-track">${spHtml}${spHtml}</div>
              </div>
            </div>
          </div>`
        : ""
    }

    <section id="events-list" class="w" style="padding:12px 0 40px">
      <div class="sec-head">
        <div>
          <span class="tag">Upcoming Events</span>
          <h2>Choose Your Experience</h2>
        </div>
      </div>
      <div class="events-grid">
        ${
          events.length
            ? events
                .map((ev) => {
                  const tiers = ev.tiers || [];
                  const minPrice = tiers.length
                    ? Math.min(...tiers.map((t) => Number(t.price || 0)))
                    : 0;
                  const seatsLeft = tiers.reduce(
                    (acc, t) => acc + Math.max(0, Number(t.capacity || 0) - Number(t.sold || 0)),
                    0
                  );
                  return `<article class="ev-card">
                    <img class="ev-poster" src="${esc(resolveImg(ev.image))}" alt="${esc(ev.title)}" loading="lazy" />
                    <div class="ev-body">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                        <span class="badge">${esc(ev.date || "TBA")}</span>
                        <span class="badge ${seatsLeft > 0 ? "ok" : "danger"}">${
                    seatsLeft > 0 ? `${seatsLeft} Passes Left` : "Sold Out"
                  }</span>
                      </div>
                      <h3 style="font-size:1.18rem">${esc(ev.title)}</h3>
                      ${ev.subtitle ? `<p style="color:#524b78;font-size:.9rem">${esc(ev.subtitle)}</p>` : ""}
                      <div class="ev-meta">
                        <span>🕒 ${esc(ev.time || "")}</span>
                        <span>📍 ${esc(ev.venue || "")}${
                    /^https?:\/\//i.test(ev.mapLink || "")
                      ? ` · <a href="${esc(
                          ev.mapLink
                        )}" target="_blank" rel="noopener" style="color:var(--p);font-weight:700">Map ↗</a>`
                      : ""
                  }</span>
                      </div>
                      <div class="ev-foot">
                        <div>
                          <small style="color:#524b78;display:block">Starting from</small>
                          <span class="price-big">₹${minPrice}</span>
                        </div>
                        <button class="btn sm" data-book="${esc(ev.id)}" ${
                    seatsLeft <= 0 ? "disabled" : ""
                  }>${seatsLeft > 0 ? "Book Pass →" : "Sold Out"}</button>
                      </div>
                    </div>
                  </article>`;
                })
                .join("")
            : `<p>No active events right now. Check back soon!</p>`
        }
      </div>
    </section>

    <footer>
      <div class="w" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
        <span>© ${new Date().getFullYear()} ${esc(S.brandName)} · Official Event Portal</span>
        <div style="display:flex;gap:14px;align-items:center">
          ${S.email ? `<a href="mailto:${esc(S.email)}">✉️ ${esc(S.email)}</a>` : ""}
          <a href="/admin" style="opacity:.7">Admin</a>
        </div>
      </div>
    </footer>
  `;
}

function renderBookingModal() {
  const modal = $("#book-modal");
  if (!activeEvent) return modal.close();

  const tiers = activeEvent.tiers || [];
  const calc = computeBreakdown({ tiers, cart, coupon: appliedCoupon, settings: S });

  modal.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:14px">
      <div>
        <span class="tag" style="margin-bottom:4px">${esc(activeEvent.date)} · ${esc(activeEvent.time)}</span>
        <h2 style="font-size:1.28rem">${esc(activeEvent.title)}</h2>
        <small style="color:#524b78">📍 ${esc(activeEvent.venue)} ${
    /^https?:\/\//i.test(activeEvent.mapLink || "")
      ? `<a href="${esc(
          activeEvent.mapLink
        )}" target="_blank" rel="noopener" style="color:var(--p);font-weight:700;margin-left:6px">Map ↗</a>`
      : ""
  }</small>
      </div>
      <button class="btn alt sm" type="button" data-act="close-modal">✕</button>
    </div>

    <h3 style="font-size:.95rem;margin-bottom:8px">1. Select Passes</h3>
    ${tiers
      .map((t) => {
        const id = t.id || t.name;
        const left = Math.max(0, Number(t.capacity || 0) - Number(t.sold || 0));
        const q = Number(cart[id] || 0);
        return `<div class="tier-row">
          <div>
            <b>${esc(t.name)}</b>
            <div style="font-size:.82rem;color:#524b78">₹${Number(t.price || 0)} · ${left} left</div>
          </div>
          <div class="qty-box">
            <button type="button" class="qty-btn" data-qty="${esc(id)}:-1" ${q <= 0 ? "disabled" : ""}>−</button>
            <b style="min-width:20px;text-align:center">${q}</b>
            <button type="button" class="qty-btn" data-qty="${esc(id)}:1" ${q >= left ? "disabled" : ""}>+</button>
          </div>
        </div>`;
      })
      .join("")}

    <div class="coupon-row">
      <input type="text" id="coupon-input" value="${esc(
        appliedCoupon?.code || ""
      )}" placeholder="Influencer Coupon Code (e.g. NEWYEAR20)" style="text-transform:uppercase" />
      <button class="btn alt sm" type="button" data-act="apply-coupon">Apply</button>
    </div>
    ${couponMsg ? `<div class="msg-ok">${esc(couponMsg)}</div>` : ""}
    ${couponErr ? `<div class="msg-err">${esc(couponErr)}</div>` : ""}

    <div class="summary-box">
      <div class="summary-line"><span>Tickets Subtotal (${calc.totalTickets})</span><b>₹${calc.subtotal.toFixed(2)}</b></div>
      ${
        calc.discount > 0
          ? `<div class="summary-line" style="color:var(--ok)"><span>Coupon (${esc(
              appliedCoupon.code
            )})</span><b>−₹${calc.discount.toFixed(2)}</b></div>`
          : ""
      }
      <div class="summary-line"><span>Platform / Gateway Fee (${calc.platformFeePct}%)</span><span>₹${calc.platformFee.toFixed(
    2
  )}</span></div>
      <div class="summary-line"><span>GST (${calc.gstPct}% on ${
    calc.gstMode === "total" ? "Ticket + Fee" : "Platform Fee"
  })</span><span>₹${calc.gst.toFixed(2)}</span></div>
      <div class="summary-line summary-total"><span>Total Payable</span><span>₹${calc.total.toFixed(2)}</span></div>
    </div>

    <form id="checkout-form">
      <h3 style="font-size:.95rem;margin-bottom:8px">2. Attendee Details (Required for QR Pass)</h3>
      <label>Full Name<input name="name" required placeholder="Enter your full name" /></label>
      <label>WhatsApp / Phone Number<input name="phone" type="tel" required placeholder="+91 98765 43210" /></label>
      <label>Email Address<input name="email" type="email" required placeholder="you@example.com" /></label>
      ${bookingErr ? `<div class="msg-err">${esc(bookingErr)}</div>` : ""}
      <button class="btn" type="submit" style="width:100%" ${
        paying || calc.totalTickets === 0 ? "disabled" : ""
      }>${paying ? "Opening Razorpay..." : `Pay ₹${calc.total.toFixed(2)} & Get QR Pass →`}</button>
    </form>
  `;

  if (!modal.open) modal.showModal();
}

function openFindPassModal() {
  const modal = $("#book-modal");
  modal.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h2>Open Your Event Pass</h2>
      <button class="btn alt sm" type="button" data-act="close-modal">✕</button>
    </div>
    <p style="color:#524b78;font-size:.9rem;margin-bottom:12px">
      Paste your Booking ID from your pass link to view & download your QR pass.
    </p>
    <form id="find-pass-form">
      <label>Booking ID<input name="bookingId" required placeholder="e.g. a1b2c3d4..." /></label>
      <button class="btn" type="submit" style="width:100%">View Pass →</button>
    </form>
  `;
  if (!modal.open) modal.showModal();
}

async function applyCoupon(codeRaw) {
  const code = String(codeRaw || "").trim().toUpperCase();
  couponMsg = "";
  couponErr = "";
  appliedCoupon = null;
  if (!code) return renderBookingModal();

  try {
    const snap = await getDoc(doc(db, "event_coupons", code));
    if (!snap.exists()) {
      couponErr = "Invalid coupon code.";
    } else {
      const c = snap.data();
      if (c.active === false) couponErr = "This coupon is inactive.";
      else if (c.expiryDate && new Date(c.expiryDate) < new Date()) couponErr = "Coupon has expired.";
      else if (c.maxUses && Number(c.usedCount || 0) >= Number(c.maxUses)) {
        couponErr = "Coupon usage limit reached.";
      } else if (c.eventId && c.eventId !== "ALL" && c.eventId !== activeEvent.id) {
        couponErr = "This coupon is not valid for this event.";
      } else {
        appliedCoupon = { code, ...c };
        couponMsg = `Coupon ${code} applied! (${
          c.discountType === "flat" ? `₹${c.discountValue} OFF` : `${c.discountValue}% OFF`
        })`;
      }
    }
  } catch (err) {
    couponErr = err.message || "Could not validate coupon";
  }
  renderBookingModal();
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-book],[data-qty],[data-act]");
  if (!b) return;
  const d = b.dataset;

  if (d.book) {
    activeEvent = events.find((ev) => ev.id === d.book) || null;
    cart = {};
    appliedCoupon = null;
    couponMsg = "";
    couponErr = "";
    bookingErr = "";
    if (activeEvent?.tiers?.length) {
      const firstId = activeEvent.tiers[0].id || activeEvent.tiers[0].name;
      const left = Number(activeEvent.tiers[0].capacity || 0) - Number(activeEvent.tiers[0].sold || 0);
      if (left > 0) cart[firstId] = 1;
    }
    renderBookingModal();
    return;
  }

  if (d.qty) {
    const [tierId, delta] = d.qty.split(":");
    cart[tierId] = Math.max(0, Number(cart[tierId] || 0) + Number(delta));
    renderBookingModal();
    return;
  }

  if (d.act === "apply-coupon") {
    applyCoupon($("#coupon-input")?.value);
    return;
  }

  if (d.act === "find-pass") {
    openFindPassModal();
    return;
  }

  if (d.act === "close-modal") {
    $("#book-modal").close();
  }
});

document.addEventListener("submit", async (e) => {
  if (e.target.id === "find-pass-form") {
    e.preventDefault();
    const id = new FormData(e.target).get("bookingId")?.toString().trim();
    if (id) location.href = `/pass?id=${encodeURIComponent(id)}`;
    return;
  }

  if (e.target.id !== "checkout-form") return;
  e.preventDefault();
  if (!activeEvent || paying) return;

  const fd = new FormData(e.target);
  const customer = {
    name: fd.get("name")?.toString().trim(),
    phone: fd.get("phone")?.toString().trim(),
    email: fd.get("email")?.toString().trim()
  };

  const apiBase = (S.vercelApiUrl || "").trim().replace(/\/+$/, "");
  if (!apiBase) {
    bookingErr = "Payment gateway backend (Vercel API URL) is not configured yet in Admin -> Settings.";
    return renderBookingModal();
  }

  const items = Object.entries(cart)
    .filter(([, qty]) => qty > 0)
    .map(([tierId, qty]) => ({ tierId, qty }));

  paying = true;
  bookingErr = "";
  renderBookingModal();

  try {
    const orderRes = await fetch(`${apiBase}/api/create-order`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        eventId: activeEvent.id,
        items,
        couponCode: appliedCoupon?.code || "",
        customer
      })
    });
    const orderData = await orderRes.json();
    if (!orderRes.ok) throw new Error(orderData.error || "Could not create Razorpay order");

    const options = {
      key: orderData.keyId || S.razorpayKeyId,
      amount: orderData.amount,
      currency: orderData.currency || "INR",
      name: S.brandName,
      description: activeEvent.title,
      order_id: orderData.orderId,
      prefill: { name: customer.name, email: customer.email, contact: customer.phone },
      theme: { color: S.color || "#5b10d6" },
      handler: async (rzpResp) => {
        toast("Verifying payment & generating QR Pass...");
        const verRes = await fetch(`${apiBase}/api/verify-payment`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...rzpResp,
            eventId: activeEvent.id,
            items,
            couponCode: appliedCoupon?.code || "",
            customer
          })
        });
        const verData = await verRes.json();
        if (!verRes.ok || !verData.bookingId) {
          bookingErr = verData.error || "Payment verification failed";
          paying = false;
          renderBookingModal();
          return;
        }
        location.href = `/pass?id=${encodeURIComponent(verData.bookingId)}`;
      },
      modal: {
        ondismiss: () => {
          paying = false;
          renderBookingModal();
        }
      }
    };

    if (!window.Razorpay) throw new Error("Razorpay SDK failed to load");
    const rzp = new window.Razorpay(options);
    rzp.open();
  } catch (err) {
    bookingErr = err.message || "Payment initialization failed";
    paying = false;
    renderBookingModal();
  }
});

(async () => {
  await loadPublicData();
  renderSite();
})();
