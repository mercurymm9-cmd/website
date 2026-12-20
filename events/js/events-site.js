import {
  doc,
  getDoc,
  collection,
  getDocs,
  query,
  orderBy
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import { db } from "./events-config.js?v=10";
import {
  DEFAULT_EVENT_SETTINGS,
  SAMPLE_EVENTS,
  SAMPLE_SPONSORS,
  esc,
  resolveImg,
  computeBreakdown
} from "./events-defaults.js?v=10";

const $ = (s) => document.querySelector(s);

let S = { ...DEFAULT_EVENT_SETTINGS };
let events = [...SAMPLE_EVENTS];
let sponsors = [...SAMPLE_SPONSORS];

let activeEvent = null;
let selectedSlotId = "";
let cart = {};
let customerDraft = { name: "", phone: "", email: "" };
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
  toast._t = setTimeout(() => el.classList.remove("show"), 3400);
}

function showVerifyOverlay(message = "Verifying payment & generating QR Pass...") {
  let el = $("#verify-overlay");
  if (!el) {
    el = document.createElement("div");
    el.id = "verify-overlay";
    el.className = "verify-overlay";
    document.body.appendChild(el);
  }
  el.innerHTML = `
    <div class="verify-card">
      <div class="spinner"></div>
      <h3 style="margin-bottom:6px">Please wait</h3>
      <p style="font-size:.9rem;color:#524b78">${esc(message)}</p>
      <p style="font-size:.76rem;color:#7a739c;margin-top:8px">Do not close or refresh this tab.</p>
    </div>
  `;
}

function hideVerifyOverlay() {
  $("#verify-overlay")?.remove();
}

function getTierRemaining(tier) {
  if (!tier || tier.soldOut === true) return 0;
  return Math.max(0, Number(tier.capacity || 0) - Number(tier.sold || 0));
}

function getSlotRemaining(slot) {
  if (!slot || slot.soldOut === true) return 0;
  return Math.max(0, Number(slot.capacity || 0) - Number(slot.sold || 0));
}

function getEventRemaining(ev) {
  if (!ev || ev.soldOut === true || ev.active === false) return 0;
  const tiers = ev.tiers || [];
  const slots = ev.slots || [];
  const tierSeats = tiers.reduce((acc, t) => acc + getTierRemaining(t), 0);
  if (!slots.length) return tierSeats;
  const slotSeats = slots.reduce((acc, sl) => acc + getSlotRemaining(sl), 0);
  return Math.min(tierSeats, slotSeats);
}

function safeHref(url) {
  return /^https?:\/\//i.test(String(url || "").trim()) ? String(url).trim() : "";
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

function ensurePartyBackdrop() {
  if (!document.body.classList.contains("ev-party") || $(".party-bg")) return;
  const colors = ["#fbbf24", "#ec4899", "#a855f7", "#22d3ee", "#fde68a", "#f472b6"];
  const confetti = Array.from({ length: 22 }, (_, i) => {
    const left = (i * 4.7 + (i % 3) * 1.4) % 98;
    const dur = 8 + (i % 7) * 1.6;
    const delay = -((i * 1.3) % 10);
    const col = colors[i % colors.length];
    const round = i % 3 === 0 ? " round" : "";
    return `<span class="confetti-piece${round}" style="left:${left.toFixed(1)}%;background:${col};animation-duration:${dur.toFixed(1)}s;animation-delay:${delay.toFixed(1)}s"></span>`;
  }).join("");

  document.body.insertAdjacentHTML(
    "afterbegin",
    `<div class="party-bg" aria-hidden="true">
      <div class="party-beam b1"></div>
      <div class="party-beam b2"></div>
      <div class="party-beam b3"></div>
      <div class="party-orb o1"></div>
      <div class="party-orb o2"></div>
      <div class="party-orb o3"></div>
      ${confetti}
    </div>`
  );
}

function renderSite() {
  document.documentElement.style.setProperty("--p", S.color || "#5b10d6");
  document.title = `${S.brandName} — Events & Passes`;
  ensurePartyBackdrop();

  const waDigits = (S.whatsapp || "").replace(/\D/g, "");
  const featured = events.find((e) => e.featured) || events[0];
  const featuredLeft = featured ? getEventRemaining(featured) : 0;

  const spHtml = sponsors
    .map((sp) => {
      const inner = `${
        sp.logo ? `<img src="${esc(resolveImg(sp.logo, { thumb: true }))}" alt="${esc(sp.name)}">` : ""
      }<span>${esc(sp.name)}</span>`;
      const href = safeHref(sp.link);
      return href
        ? `<a class="sponsor-pill" href="${esc(href)}" target="_blank" rel="noopener">${inner}</a>`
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
                ? `<button class="btn" data-book="${esc(featured.id)}" ${
                    featuredLeft <= 0 ? "disabled" : ""
                  }>${featuredLeft > 0 ? "Book Passes Now →" : "Sold Out"}</button>`
                : ""
            }
            <a class="btn alt" href="#events-list">Explore Events</a>
          </div>
        </div>
        <div>
          ${
            S.heroImage || featured?.image
              ? `<div class="hero-poster-wrap"><img class="hero-poster" src="${esc(resolveImg(S.heroImage || featured.image))}" alt="${esc(
                  featured?.title || S.brandName
                )}" /></div>`
              : ""
          }
        </div>
      </div>
    </section>

    <div class="vibe-ribbon" aria-hidden="true">
      <div class="vibe-track">
        <span>✨ Live Music & DJ Nights</span>
        <span>🎉 Grand Celebration Experience</span>
        <span>🔥 Exclusive Influencer Promo Codes</span>
        <span>🎟️ Instant Digital QR Passes</span>
        <span>🥳 Countdown, Lights & Good Vibes</span>
        <span>✨ Live Music & DJ Nights</span>
        <span>🎉 Grand Celebration Experience</span>
        <span>🔥 Exclusive Influencer Promo Codes</span>
        <span>🎟️ Instant Digital QR Passes</span>
        <span>🥳 Countdown, Lights & Good Vibes</span>
      </div>
    </div>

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
                  const seatsLeft = getEventRemaining(ev);
                  const mapUrl = safeHref(ev.mapLink);

                  return `<article class="ev-card ${seatsLeft <= 0 ? "is-soldout" : ""}">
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
                    mapUrl
                      ? ` · <a href="${esc(
                          mapUrl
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
  const eventLeft = getEventRemaining(activeEvent);
  const mapUrl = safeHref(activeEvent.mapLink);
  const calc = computeBreakdown({ tiers, cart, coupon: appliedCoupon, settings: S });

  modal.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:12px">
      <div>
        <span class="tag" style="margin-bottom:4px">${esc(activeEvent.category || activeEvent.date)} · ${esc(
    activeEvent.time
  )}</span>
        <h2 style="font-size:1.28rem">${esc(activeEvent.title)}</h2>
        <small style="color:#524b78">📍 ${esc(activeEvent.venue)} ${
    mapUrl
      ? `<a href="${esc(
          mapUrl
        )}" target="_blank" rel="noopener" style="color:var(--p);font-weight:700;margin-left:6px">Map ↗</a>`
      : ""
  }</small>
      </div>
      <button class="btn alt sm" type="button" data-act="close-modal">✕</button>
    </div>

    ${
      eventLeft <= 0
        ? `<div class="msg-err" style="margin-bottom:12px"><b>Sold Out:</b> Booking is currently closed for this event.</div>`
        : ""
    }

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
                 const left = getSlotRemaining(sl);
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
        const left = getTierRemaining(t);
        const q = Math.min(Number(cart[id] || 0), left);
        cart[id] = q;
        return `<div class="tier-row ${left <= 0 ? "is-soldout" : ""}">
          <div>
            <b>${esc(t.name)}</b> ${left <= 0 ? '<span class="badge danger" style="margin-left:6px">Sold Out</span>' : ""}
            <div style="font-size:.82rem;color:#524b78">₹${Number(t.price || 0)} · ${
          left > 0 ? `${left} available` : "Unavailable"
        }</div>
          </div>
          <div class="qty-box">
            <button type="button" class="qty-btn" data-qty="${esc(id)}:-1" ${q <= 0 ? "disabled" : ""}>−</button>
            <b style="min-width:20px;text-align:center">${q}</b>
            <button type="button" class="qty-btn" data-qty="${esc(id)}:1" ${
          q >= left || q >= 25 ? "disabled" : ""
        }>+</button>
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
      <label>Full Name<input name="name" data-draft="name" required maxlength="100" value="${esc(
        customerDraft.name
      )}" placeholder="Enter your full name" /></label>
      <label>WhatsApp / Phone Number<input name="phone" data-draft="phone" type="tel" required maxlength="20" value="${esc(
        customerDraft.phone
      )}" placeholder="+91 98765 43210" /></label>
      <label>Email Address<input name="email" data-draft="email" type="email" required maxlength="120" value="${esc(
        customerDraft.email
      )}" placeholder="you@example.com" /></label>
      ${bookingErr ? `<div class="msg-err">${esc(bookingErr)}</div>` : ""}
      <button class="btn" type="submit" style="width:100%" ${
        paying || eventLeft <= 0 || calc.totalTickets === 0 ? "disabled" : ""
      }>${
    eventLeft <= 0
      ? "Sold Out"
      : paying
      ? "Opening Razorpay..."
      : `Pay ₹${calc.total.toFixed(2)} & Get QR Pass →`
  }</button>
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

document.addEventListener("input", (e) => {
  const key = e.target?.dataset?.draft;
  if (key && key in customerDraft) {
    customerDraft[key] = e.target.value;
  }
});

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
      const firstOpen = activeEvent.slots.find((sl) => getSlotRemaining(sl) > 0);
      selectedSlotId = firstOpen ? firstOpen.id || firstOpen.label : "";
    }
    if (activeEvent?.tiers?.length && getEventRemaining(activeEvent) > 0) {
      const firstOpenTier = activeEvent.tiers.find((t) => getTierRemaining(t) > 0);
      if (firstOpenTier) {
        cart[firstOpenTier.id || firstOpenTier.name] = 1;
      }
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
    const tier = (activeEvent?.tiers || []).find((t) => (t.id || t.name) === tierId);
    const maxAllowed = Math.min(25, getTierRemaining(tier));
    cart[tierId] = Math.min(maxAllowed, Math.max(0, Number(cart[tierId] || 0) + Number(delta)));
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
    name: fd.get("name")?.toString().trim() || "",
    phone: fd.get("phone")?.toString().trim() || "",
    email: fd.get("email")?.toString().trim() || ""
  };
  customerDraft = { ...customer };

  if (getEventRemaining(activeEvent) <= 0) {
    bookingErr = "Sorry, this event is sold out.";
    return renderBookingModal();
  }

  if (activeEvent.slots?.length && !selectedSlotId) {
    bookingErr = "Please select an available day/time slot.";
    return renderBookingModal();
  }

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

  if (!items.length) {
    bookingErr = "Please select at least 1 pass.";
    return renderBookingModal();
  }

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

    if (!window.Razorpay) throw new Error("Razorpay SDK failed to load. Please refresh and try again.");

    let paymentCompleted = false;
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
        paymentCompleted = true;
        showVerifyOverlay("Verifying payment & generating your QR Pass...");
        try {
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
            throw new Error(verData.error || "Payment verification failed");
          }
          try {
            localStorage.removeItem(EV_CACHE_KEY);
          } catch {}
          location.href = `/pass?id=${encodeURIComponent(verData.bookingId)}`;
        } catch (verErr) {
          hideVerifyOverlay();
          bookingErr = verErr.message || "Payment verification failed. Contact support with your payment ID.";
          paying = false;
          renderBookingModal();
        }
      },
      modal: {
        ondismiss: () => {
          if (!paymentCompleted) {
            paying = false;
            bookingErr = "Payment was cancelled. You can try again whenever ready.";
            renderBookingModal();
          }
        }
      }
    };

    const rzp = new window.Razorpay(options);
    rzp.on("payment.failed", (resp) => {
      paymentCompleted = false;
      const reason = resp?.error?.description || resp?.error?.reason || "Payment failed";
      toast(`Payment failed: ${reason}`);
      bookingErr = `Payment failed: ${reason}. Please try again.`;
      paying = false;
      renderBookingModal();
    });

    // CRITICAL FIX: Close native <dialog> before opening Razorpay Checkout so the top-layer
    // dialog never sits ON TOP of Razorpay's payment popup!
    const modal = $("#book-modal");
    if (modal && modal.open) modal.close();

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
