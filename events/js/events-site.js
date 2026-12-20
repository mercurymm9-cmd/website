import {
  doc,
  getDoc,
  collection,
  getDocs,
  query,
  orderBy
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import { db } from "./events-config.js?v=8";
import {
  DEFAULT_EVENT_SETTINGS,
  SAMPLE_EVENTS,
  SAMPLE_SPONSORS,
  esc,
  resolveImg,
  computeBreakdown
} from "./events-defaults.js?v=8";

const $ = (s) => document.querySelector(s);

let S = { ...DEFAULT_EVENT_SETTINGS };
let events = [...SAMPLE_EVENTS];
let sponsors = [...SAMPLE_SPONSORS];

let activeEvent = null;
let selectedSlotId = "";
let cart = {};
let appliedCoupon = null;
let couponMsg = "";
let couponErr = "";
let bookingErr = "";
let paying = false;
let cdTimer = null;

function toast(msg) {
  const el = $("#toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("show"), 3200);
}

const EV_CACHE_KEY = "mmm_events_cache_v1";
const EV_CACHE_TTL_MS = 15 * 1000;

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

    if (setSnap.exists()) {
      const d = setSnap.data();
      S = { ...DEFAULT_EVENT_SETTINGS, ...d };
      if (!S.vercelApiUrl) S.vercelApiUrl = DEFAULT_EVENT_SETTINGS.vercelApiUrl;
      if (!S.logo) S.logo = DEFAULT_EVENT_SETTINGS.logo;
    }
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

function renderCountdownMarkup(dateStr, time24 = "20:00") {
  if (!dateStr) return "";
  const iso = `${dateStr}T${time24 || "20:00"}:00`;
  return `<div class="countdown-box" data-countdown="${esc(iso)}">
    <div class="cd-cell"><b data-cd="d">--</b><span>Days</span></div>
    <div class="cd-cell"><b data-cd="h">--</b><span>Hrs</span></div>
    <div class="cd-cell"><b data-cd="m">--</b><span>Min</span></div>
    <div class="cd-cell"><b data-cd="s">--</b><span>Sec</span></div>
  </div>`;
}

function startCountdowns() {
  if (cdTimer) clearInterval(cdTimer);
  const update = () => {
    const now = Date.now();
    document.querySelectorAll("[data-countdown]").forEach((box) => {
      const target = new Date(box.dataset.countdown).getTime();
      if (!Number.isFinite(target)) return;
      const diff = Math.max(0, target - now);
      const d = Math.floor(diff / 86400000);
      const h = Math.floor((diff % 86400000) / 3600000);
      const m = Math.floor((diff % 3600000) / 60000);
      const s = Math.floor((diff % 60000) / 1000);
      box.querySelector('[data-cd="d"]').textContent = String(d).padStart(2, "0");
      box.querySelector('[data-cd="h"]').textContent = String(h).padStart(2, "0");
      box.querySelector('[data-cd="m"]').textContent = String(m).padStart(2, "0");
      box.querySelector('[data-cd="s"]').textContent = String(s).padStart(2, "0");
    });
  };
  update();
  cdTimer = setInterval(update, 1000);
}

function renderSite() {
  document.documentElement.style.setProperty("--p", S.color || "#5b10d6");
  document.title = `${S.brandName} — Events & Passes`;

  const waDigits = (S.whatsapp || "").replace(/\D/g, "");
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
          ${featured?.date ? renderCountdownMarkup(featured.date, featured.startTime) : ""}
          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px">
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
            S.heroImage || featured?.image
              ? `<img class="hero-poster" src="${esc(resolveImg(S.heroImage || featured.image))}" alt="${esc(
                  featured?.title || S.brandName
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
                  const slots = ev.slots || [];
                  const minPrice = tiers.length
                    ? Math.min(...tiers.map((t) => Number(t.price || 0)))
                    : 0;
                  const tierSeats = tiers.reduce(
                    (acc, t) => acc + Math.max(0, Number(t.capacity || 0) - Number(t.sold || 0)),
                    0
                  );
                  const seatsLeft = slots.length
                    ? Math.min(
                        tierSeats,
                        slots.reduce(
                          (acc, sl) => acc + Math.max(0, Number(sl.capacity || 0) - Number(sl.sold || 0)),
                          0
                        )
                      )
                    : tierSeats;

                  return `<article class="ev-card">
                    <img class="ev-poster" src="${esc(resolveImg(ev.image))}" alt="${esc(ev.title)}" loading="lazy" />
                    <div class="ev-body">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                        <span class="badge">${esc(ev.category || ev.date || "Event")}</span>
                        <span class="badge ${seatsLeft > 0 ? "ok" : "danger"}">${
                    seatsLeft > 0 ? `🔥 ${seatsLeft} Passes Available` : "Sold Out"
                  }</span>
                      </div>
                      <h3 style="font-size:1.18rem">${esc(ev.title)}</h3>
                      ${ev.subtitle ? `<p style="color:#524b78;font-size:.9rem">${esc(ev.subtitle)}</p>` : ""}
                      <div class="ev-meta">
                        <span>📅 ${esc(ev.date || "TBA")} · 🕒 ${esc(ev.time || "")}</span>
                        <span>📍 ${esc(ev.venue || "")}${
                    /^https?:\/\//i.test(ev.mapLink || "")
                      ? ` · <a href="${esc(
                          ev.mapLink
                        )}" target="_blank" rel="noopener" style="color:var(--p);font-weight:700">Map ↗</a>`
                      : ""
                  }</span>
                        ${
                          slots.length
                            ? `<span>🗓️ ${slots.length} Day / Time Slot(s) Available</span>`
                            : ""
                        }
                      </div>
                      ${renderCountdownMarkup(ev.date, ev.startTime)}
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
        <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap">
          ${
            waDigits
              ? `<a href="https://wa.me/${esc(waDigits)}" target="_blank" rel="noopener">💬 WhatsApp Support</a>`
              : ""
          }
          ${S.email ? `<a href="mailto:${esc(S.email)}">✉️ ${esc(S.email)}</a>` : ""}
          <a href="/admin" style="opacity:.7">Admin</a>
        </div>
      </div>
    </footer>

    ${
      waDigits
        ? `<a class="wa-float" href="https://wa.me/${esc(
            waDigits
          )}" target="_blank" rel="noopener" aria-label="Chat on WhatsApp" title="WhatsApp Enquiry">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 00-7.8 13.5L3 21l4.7-1.2A9 9 0 1012 3z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M9.5 9.2c.2-.4.4-.4.7-.4h.5c.2 0 .4.1.5.4l.6 1.5c.1.2 0 .4-.1.6l-.5.5a6.5 6.5 0 002.6 2.6l.5-.5c.2-.2.4-.2.6-.1l1.5.6c.3.1.4.3.4.5v.5c0 .3-.2.6-.6.8-.5.3-1.4.4-2.5 0a9.5 9.5 0 01-4.8-4.8c-.4-1.1-.3-2 0-2.5z" fill="currentColor"/></svg>
          </a>`
        : ""
    }
  `;

  startCountdowns();
}

function renderBookingModal() {
  const modal = $("#book-modal");
  if (!activeEvent) return modal.close();

  const tiers = activeEvent.tiers || [];
  const slots = activeEvent.slots || [];
  const calc = computeBreakdown({ tiers, cart, coupon: appliedCoupon, settings: S });

  modal.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:12px">
      <div>
        <span class="tag" style="margin-bottom:4px">${esc(activeEvent.category || activeEvent.date)} · ${esc(
    activeEvent.time
  )}</span>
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

    ${
      activeEvent.description
        ? `<p style="font-size:.88rem;color:#4b4470;margin-bottom:12px;white-space:pre-line">${esc(
            activeEvent.description
          )}</p>`
        : ""
    }

    ${
      slots.length
        ? `<h3 style="font-size:.95rem;margin-bottom:8px">1. Choose Day / Time Slot</h3>
           <div class="slot-grid">
             ${slots
               .map((sl) => {
                 const sid = sl.id || sl.label;
                 const left = Math.max(0, Number(sl.capacity || 0) - Number(sl.sold || 0));
                 const isSel = selectedSlotId === sid;
                 return `<button type="button" class="slot-pill ${isSel ? "active" : ""}" data-pick-slot="${esc(
                   sid
                 )}" ${left <= 0 ? "disabled" : ""}>
                   <div>${esc(sl.label)}</div>
                   <small style="font-weight:600;opacity:.85">${left > 0 ? `${left} passes left` : "Sold Out"}</small>
                 </button>`;
               })
               .join("")}
           </div>`
        : ""
    }

    <h3 style="font-size:.95rem;margin-bottom:8px">${slots.length ? "2." : "1."} Select Passes</h3>
    ${tiers
      .map((t) => {
        const id = t.id || t.name;
        const left = Math.max(0, Number(t.capacity || 0) - Number(t.sold || 0));
        const q = Number(cart[id] || 0);
        return `<div class="tier-row">
          <div>
            <b>${esc(t.name)}</b>
            <div style="font-size:.82rem;color:#524b78">₹${Number(t.price || 0)} · ${left} available</div>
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
      <div class="summary-line"><span>Tickets Subtotal (${calc.totalTickets})</span><b>₹${calc.subtotal.toFixed(
    2
  )}</b></div>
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
      <h3 style="font-size:.95rem;margin-bottom:8px">${slots.length ? "3." : "2."} Attendee Details (Required for QR Pass)</h3>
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
  const b = e.target.closest("[data-book],[data-qty],[data-act],[data-pick-slot]");
  if (!b) return;
  const d = b.dataset;

  if (d.book) {
    activeEvent = events.find((ev) => ev.id === d.book) || null;
    cart = {};
    appliedCoupon = null;
    couponMsg = "";
    couponErr = "";
    bookingErr = "";
    selectedSlotId = "";
    if (activeEvent?.slots?.length) {
      const firstOpen = activeEvent.slots.find(
        (sl) => Number(sl.capacity || 0) - Number(sl.sold || 0) > 0
      );
      selectedSlotId = firstOpen ? firstOpen.id || firstOpen.label : "";
    }
    if (activeEvent?.tiers?.length) {
      const firstId = activeEvent.tiers[0].id || activeEvent.tiers[0].name;
      const left = Number(activeEvent.tiers[0].capacity || 0) - Number(activeEvent.tiers[0].sold || 0);
      if (left > 0) cart[firstId] = 1;
    }
    renderBookingModal();
    return;
  }

  if (d.pickSlot) {
    selectedSlotId = d.pickSlot;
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

  const apiBase = (S.vercelApiUrl || DEFAULT_EVENT_SETTINGS.vercelApiUrl || "")
    .trim()
    .replace(/\/+$/, "");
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
        slotId: selectedSlotId,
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
            slotId: selectedSlotId,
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
        try {
          localStorage.removeItem(EV_CACHE_KEY);
        } catch {}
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
