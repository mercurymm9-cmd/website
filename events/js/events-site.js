import {
  doc,
  getDoc,
  collection,
  getDocs,
  query,
  orderBy
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import { db } from "./events-config.js?v=16";
import {
  DEFAULT_EVENT_SETTINGS,
  SAMPLE_EVENTS,
  SAMPLE_SPONSORS,
  esc,
  resolveImg,
  computeBreakdown
} from "./events-defaults.js?v=16";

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

function getEventMenuImage(ev) {
  const custom = String(ev?.menuImage || "").trim();
  if (custom) return custom;
  if (/\bvip\b/i.test(String(ev?.title || ""))) return "assets/vip-food-menu.jpg";
  return "";
}

function formatSubtitleWithMenu(ev) {
  const sub = String(ev?.subtitle || "");
  const menuImg = getEventMenuImage(ev);
  if (!menuImg) {
    return sub ? `<p style="font-size:.9rem">${esc(sub)}</p>` : "";
  }
  const safeSub = esc(sub);
  if (/included?\s*food/i.test(sub)) {
    const highlighted = safeSub.replace(
      /(included?\s*food)/i,
      `<button type="button" class="food-menu-chip" data-open-menu="${esc(ev.id)}" title="Click to view full Grand Buffet Menu">🍽️ $1 · View Menu</button>`
    );
    return `<p style="font-size:.9rem;line-height:1.7">${highlighted}</p>`;
  }
  return `<p style="font-size:.9rem;line-height:1.7">${safeSub}${safeSub ? " " : ""}<button type="button" class="food-menu-chip" data-open-menu="${esc(ev.id)}" title="Click to view full Grand Buffet Menu">🍽️ View Food Menu</button></p>`;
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
  const phoneDisplay = (S.supportPhone || "").trim() || (waDigits ? `+${waDigits}` : "");
  const phoneDigits = phoneDisplay.replace(/\D/g, "");
  const featured = events.find((e) => e.featured) || events[0];
  const featuredLeft = featured ? getEventRemaining(featured) : 0;

  const fabItems = [];
  if (safeHref(S.instagram)) {
    fabItems.push(`<a class="fab-btn fab-ig" href="${esc(safeHref(S.instagram))}" target="_blank" rel="noopener" aria-label="Instagram" title="Instagram"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/></svg></a>`);
  }
  if (safeHref(S.youtube)) {
    fabItems.push(`<a class="fab-btn fab-yt" href="${esc(safeHref(S.youtube))}" target="_blank" rel="noopener" aria-label="YouTube" title="YouTube"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M21.6 7.2a2.8 2.8 0 00-2-2C17.9 4.7 12 4.7 12 4.7s-5.9 0-7.6.5a2.8 2.8 0 00-2 2A29 29 0 002 12a29 29 0 00.4 4.8 2.8 2.8 0 002 2c1.7.5 7.6.5 7.6.5s5.9 0 7.6-.5a2.8 2.8 0 002-2A29 29 0 0022 12a29 29 0 00-.4-4.8zM10 15.1V8.9l5.2 3.1-5.2 3.1z"/></svg></a>`);
  }
  if (safeHref(S.facebook)) {
    fabItems.push(`<a class="fab-btn fab-fb" href="${esc(safeHref(S.facebook))}" target="_blank" rel="noopener" aria-label="Facebook" title="Facebook"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M13.5 21v-8h2.7l.4-3h-3.1V8.1c0-.9.3-1.5 1.6-1.5h1.6V3.9c-.8-.1-1.6-.2-2.4-.2-2.4 0-4 1.4-4 4.1V10H7.6v3h2.7v8h3.2z"/></svg></a>`);
  }
  if (safeHref(S.twitter)) {
    fabItems.push(`<a class="fab-btn fab-x" href="${esc(safeHref(S.twitter))}" target="_blank" rel="noopener" aria-label="X (Twitter)" title="X / Twitter"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M18.2 3h3l-6.6 7.5L22.3 21h-6l-4.7-6.2L6.2 21h-3l7-8L2.7 3h6.2l4.2 5.6L18.2 3zm-1 16.2h1.7L7.9 4.7H6.1l11.1 14.5z"/></svg></a>`);
  }
  if (phoneDigits) {
    fabItems.push(`<a class="fab-btn fab-call" href="tel:+${esc(phoneDigits)}" aria-label="Call Support" title="Call ${esc(phoneDisplay)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.9v3a2 2 0 01-2.2 2 19.8 19.8 0 01-8.6-3.1 19.5 19.5 0 01-6-6A19.8 19.8 0 012.1 4.2 2 2 0 014.1 2h3a2 2 0 012 1.7c.1 1 .4 1.9.7 2.8a2 2 0 01-.5 2.1L8.1 9.9a16 16 0 006 6l1.3-1.2a2 2 0 012.1-.5c.9.3 1.8.6 2.8.7a2 2 0 011.7 2z"/></svg></a>`);
  }
  if (waDigits) {
    fabItems.push(`<a class="fab-btn fab-wa" href="https://wa.me/${esc(waDigits)}" target="_blank" rel="noopener" aria-label="Chat on WhatsApp" title="WhatsApp Enquiry"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 00-7.8 13.5L3 21l4.7-1.2A9 9 0 1012 3z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M9.5 9.2c.2-.4.4-.4.7-.4h.5c.2 0 .4.1.5.4l.6 1.5c.1.2 0 .4-.1.6l-.5.5a6.5 6.5 0 002.6 2.6l.5-.5c.2-.2.4-.2.6-.1l1.5.6c.3.1.4.3.4.5v.5c0 .3-.2.6-.6.8-.5.3-1.4.4-2.5 0a9.5 9.5 0 01-4.8-4.8c-.4-1.1-.3-2 0-2.5z" fill="currentColor"/></svg></a>`);
  }

  const cleanSponsors = sponsors.filter((sp) => (sp.name || "").trim() || (sp.logo || "").trim());
  const spHtml = cleanSponsors
    .map((sp) => {
      const inner = `${
        sp.logo
          ? `<img src="${esc(resolveImg(sp.logo, { thumb: true }))}" alt="${esc(sp.name || "Sponsor")}" loading="lazy" onerror="this.style.display='none'">`
          : ""
      }${sp.name ? `<span>${esc(sp.name)}</span>` : ""}`;
      const href = safeHref(sp.link);
      return href
        ? `<a class="sponsor-pill" href="${esc(href)}" target="_blank" rel="noopener">${inner}</a>`
        : `<span class="sponsor-pill">${inner}</span>`;
    })
    .join("");
  const useMarquee = cleanSponsors.length >= 4;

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
              events.length > 1
                ? `<button class="btn" type="button" data-act="scroll-events">Book Passes Now →</button>
                   <button class="btn alt" type="button" data-act="find-pass">My Pass</button>`
                : featured
                ? `<button class="btn" data-book="${esc(featured.id)}" ${
                    featuredLeft <= 0 ? "disabled" : ""
                  }>${featuredLeft > 0 ? "Book Passes Now →" : "Sold Out"}</button>
                   <a class="btn alt" href="#events-list">Explore Events</a>`
                : `<a class="btn" href="#events-list">Explore Events</a>`
            }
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
      cleanSponsors.length
        ? `<div class="sponsors-band">
            <div class="w sponsors-inner">
              <span class="sponsors-label">Official Sponsors & Partners</span>
              <div class="marquee">
                ${
                  useMarquee
                    ? `<div class="marquee-track">${spHtml}${spHtml}</div>`
                    : `<div class="marquee-track-single">${spHtml}</div>`
                }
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
                    <img class="ev-poster" src="${esc(resolveImg(ev.image || "assets/event-default.jpg"))}" alt="${esc(ev.title)}" loading="lazy" onerror="this.onerror=null;this.src='assets/event-default.jpg'" />
                    <div class="ev-body">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                        <span class="badge">${esc(ev.category || ev.date || "Event")}</span>
                        <span class="badge ${seatsLeft > 0 ? "ok" : "danger"}">${
                    seatsLeft > 0 ? `🔥 ${seatsLeft} Passes Available` : "Sold Out"
                  }</span>
                      </div>
                      <h3 style="font-size:1.18rem">${esc(ev.title)}</h3>
                      ${formatSubtitleWithMenu(ev)}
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
      <div class="w" style="display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap">
        <span>© ${new Date().getFullYear()} ${esc(S.brandName)} · Official Event Portal</span>
        <div class="footer-links">
          ${
            phoneDigits
              ? `<a class="footer-link" href="tel:+${esc(phoneDigits)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.9v3a2 2 0 01-2.2 2 19.8 19.8 0 01-8.6-3.1 19.5 19.5 0 01-6-6A19.8 19.8 0 012.1 4.2 2 2 0 014.1 2h3a2 2 0 012 1.7c.1 1 .4 1.9.7 2.8a2 2 0 01-.5 2.1L8.1 9.9a16 16 0 006 6l1.3-1.2a2 2 0 012.1-.5c.9.3 1.8.6 2.8.7a2 2 0 011.7 2z"/></svg>${esc(phoneDisplay)}</a>`
              : ""
          }
          ${
            waDigits
              ? `<a class="footer-link" href="https://wa.me/${esc(waDigits)}" target="_blank" rel="noopener">💬 WhatsApp Support</a>`
              : ""
          }
          ${S.email ? `<a class="footer-link" href="mailto:${esc(S.email)}">✉️ ${esc(S.email)}</a>` : ""}
        </div>
      </div>
    </footer>

    ${fabItems.length ? `<div class="fab-stack" aria-label="Quick Contact & Social Links">${fabItems.join("")}</div>` : ""}
  `;

  startCountdowns();
}

function renderBookingModal() {
  const modal = $("#book-modal");
  if (!activeEvent) return modal.close();
  modal.classList.remove("menu-modal-wide");

  const tiers = activeEvent.tiers || [];
  const slots = activeEvent.slots || [];
  const eventLeft = getEventRemaining(activeEvent);
  const mapUrl = safeHref(activeEvent.mapLink);
  const menuImg = getEventMenuImage(activeEvent);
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
      menuImg
        ? `<div style="margin-bottom:12px">
            <button type="button" class="food-menu-chip" data-open-menu="${esc(activeEvent.id)}">🍽️ Included Food — View Grand Buffet Menu</button>
          </div>`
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

function getRecentPass() {
  try {
    const raw = localStorage.getItem("mmm_recent_pass_v1");
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function openMenuModal(ev) {
  const menuImg = getEventMenuImage(ev);
  if (!ev || !menuImg) return;
  const fullUrl = resolveImg(menuImg);
  const left = getEventRemaining(ev);
  const modal = $("#book-modal");
  modal.classList.add("menu-modal-wide");
  modal.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:10px">
      <div>
        <span class="tag" style="margin-bottom:4px">🍽️ Included with ${esc(ev.title)}</span>
        <h2 style="font-size:1.22rem">Grand Buffet Food Menu</h2>
      </div>
      <button class="btn alt sm" type="button" data-act="close-modal">✕</button>
    </div>
    <div class="menu-img-wrap" id="menu-img-wrap">
      <img src="${esc(fullUrl)}" alt="${esc(ev.title)} Food Menu Card" />
    </div>
    <div class="menu-modal-actions">
      <button class="btn alt sm" type="button" data-act="toggle-menu-zoom">🔍 Zoom In</button>
      <a class="btn alt sm" href="${esc(fullUrl)}" target="_blank" rel="noopener">Open Full Image ↗</a>
      <button class="btn sm" type="button" data-book="${esc(ev.id)}" style="margin-left:auto" ${left <= 0 ? "disabled" : ""}>${left > 0 ? `Book ${esc(ev.title)} →` : "Sold Out"}</button>
    </div>
  `;
  if (!modal.open) modal.showModal();
}

function openFindPassModal(errorText = "", matches = null) {
  const modal = $("#book-modal");
  modal.classList.remove("menu-modal-wide");
  const recent = getRecentPass();
  modal.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h2>🎟️ Open Your Event Pass</h2>
      <button class="btn alt sm" type="button" data-act="close-modal">✕</button>
    </div>
    ${
      recent?.bookingId
        ? `<div class="pass-code-banner" style="margin-bottom:14px">
            <div>
              <small style="display:block;color:#524b78;font-weight:700">Your Recent Pass</small>
              <b class="pass-code-val" style="font-size:1.05rem">${esc(recent.passCode || "View Pass")}</b>
              <div style="font-size:.82rem;color:#524b78">${esc(recent.eventTitle || "")}</div>
            </div>
            <a class="btn sm" href="/pass?id=${encodeURIComponent(recent.bookingId)}">Open Pass →</a>
          </div>`
        : ""
    }
    <p style="color:#524b78;font-size:.9rem;margin-bottom:12px">
      Enter your <b>Pass Code</b> (e.g. <code>MMM-A1B2C3</code>) OR your booked <b>10-digit Phone Number</b>.
    </p>
    <form id="find-pass-form">
      <label>Pass Code or Phone Number<input name="query" required placeholder="MMM-A1B2C3 or 9876543210" autocomplete="off" /></label>
      ${errorText ? `<div class="msg-err">${esc(errorText)}</div>` : ""}
      <button class="btn" type="submit" style="width:100%">Find My Pass →</button>
    </form>
    ${
      Array.isArray(matches) && matches.length
        ? `<div style="margin-top:14px;display:grid;gap:8px">
            <small style="font-weight:700;color:#524b78">Found ${matches.length} pass(es):</small>
            ${matches
              .map(
                (m) => `<div class="tier-row" style="margin:0">
                  <div>
                    <b>${esc(m.passCode || "Pass")}</b> · ${esc(m.eventTitle)}
                    <div style="font-size:.8rem;color:#524b78">${esc(m.eventDate)}${m.slotLabel ? ` · ${esc(m.slotLabel)}` : ""} · ${m.totalTickets} Pass(es)</div>
                  </div>
                  <a class="btn sm" href="/pass?id=${encodeURIComponent(m.bookingId)}">Open →</a>
                </div>`
              )
              .join("")}
          </div>`
        : ""
    }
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
  const b = e.target.closest("[data-book],[data-qty],[data-act],[data-pick-slot],[data-open-menu]");
  if (!b) return;
  const d = b.dataset;

  if (d.openMenu) {
    const ev = events.find((item) => item.id === d.openMenu);
    if (ev) openMenuModal(ev);
    return;
  }

  if (d.act === "toggle-menu-zoom") {
    const wrap = $("#menu-img-wrap");
    if (wrap) {
      const zoomed = wrap.classList.toggle("zoomed");
      b.textContent = zoomed ? "🔎 Fit Screen" : "🔍 Zoom In";
    }
    return;
  }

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

  if (d.act === "scroll-events") {
    const target = $("#events-list");
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      target.classList.remove("events-highlight");
      void target.offsetWidth;
      target.classList.add("events-highlight");
    }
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
    const q = new FormData(e.target).get("query")?.toString().trim() || "";
    if (!q) return;
    const btn = e.target.querySelector('button[type="submit"]');
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Searching...";
    }
    try {
      const apiBase = (S.vercelApiUrl || DEFAULT_EVENT_SETTINGS.vercelApiUrl || "")
        .trim()
        .replace(/\/+$/, "");
      if (!apiBase) throw new Error("Pass lookup backend is not configured.");
      const res = await fetch(`${apiBase}/api/find-pass`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Pass not found");
      if (data.matches?.length === 1) {
        location.href = `/pass?id=${encodeURIComponent(data.matches[0].bookingId)}`;
        return;
      }
      openFindPassModal("", data.matches || []);
    } catch (err) {
      openFindPassModal(err.message || "Could not find pass.");
    }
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
