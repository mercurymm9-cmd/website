import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  updateDoc,
  collection,
  getDocs,
  serverTimestamp,
  query,
  orderBy
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import { auth, db, CLOUDINARY_DEFAULT } from "./events-config.js?v=16";
import { DEFAULT_EVENT_SETTINGS, SAMPLE_EVENTS, esc, resolveImg } from "./events-defaults.js?v=16";

const $ = (s) => document.querySelector(s);
const EV_CACHE_KEY = "mmm_events_cache_v1";

let user = null;
let tab = "dashboard";
let S = { ...DEFAULT_EVENT_SETTINGS };
let events = [];
let coupons = [];
let sponsors = [];
let bookings = [];

let editEvent = null;
let editCoupon = null;
let editSponsor = null;
let searchBooking = "";
let filterEventId = "ALL";
let scannerEventId = "ALL";
let scanResult = null;
let eventFormErr = "";
let eventFormOk = "";
let couponFormErr = "";
let couponFormOk = "";
let sponsorFormErr = "";
let sponsorFormOk = "";
let settingsFormErr = "";
let settingsFormOk = "";
let qrScanner = null;
let loginErr = "";
let busy = false;

function toast(msg) {
  const el = $("#toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("show"), 3400);
}

function clearPublicCache() {
  try {
    localStorage.removeItem(EV_CACHE_KEY);
  } catch {}
}

async function optimizeImageForUpload(file, fieldName) {
  if (!file.type.startsWith("image/") || /svg|gif/i.test(file.type)) {
    return { file, name: file.name };
  }
  const maxDim = /logo/i.test(fieldName) ? 512 : 1600;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const blob = await new Promise((r) => canvas.toBlob((b) => r(b), "image/webp", 0.84));
    if (blob && blob.size < file.size) {
      return { file: blob, name: `${file.name.replace(/\.[^/.]+$/, "")}.webp` };
    }
  } catch {}
  return { file, name: file.name };
}

async function uploadToCloudinary(file, fieldName = "image") {
  const cloudName = (S.cloudinaryCloudName || "").trim() || CLOUDINARY_DEFAULT.cloudName;
  const uploadPreset = (S.cloudinaryUploadPreset || "").trim() || CLOUDINARY_DEFAULT.uploadPreset;
  const optimized = await optimizeImageForUpload(file, fieldName);
  const fd = new FormData();
  fd.append("file", optimized.file, optimized.name);
  fd.append("upload_preset", uploadPreset);
  fd.append("folder", "mercury-events");

  const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
    method: "POST",
    body: fd
  });
  const data = await res.json();
  if (!res.ok || !data.secure_url) throw new Error(data.error?.message || "Upload failed");
  return data.secure_url;
}

function imgField(name, val, labelText) {
  const preview = val ? resolveImg(val, { thumb: true }) : "";
  return `<div class="full">
    <label>${esc(labelText)}</label>
    <div class="img-field">
      <div class="img-preview">
        ${preview ? `<img src="${esc(preview)}" alt="Preview">` : '<span style="color:#524b78;font-size:.82rem">No image</span>'}
        <div style="flex:1;min-width:200px">
          <span style="display:block;font-size:.75rem;color:#524b78;margin-bottom:2px">Option 1: Paste Image URL</span>
          <input type="text" name="${esc(name)}" data-img-url="${esc(name)}" value="${esc(
    val || ""
  )}" placeholder="https://... or assets/..." style="margin:0" />
        </div>
      </div>
      <div class="upload-row">
        <span style="font-size:.75rem;color:#524b78">Option 2: Upload file</span>
        <input type="file" accept="image/*" data-upload-for="${esc(name)}" />
        <button type="button" class="btn sm danger" data-clear-img="${esc(name)}">Remove</button>
      </div>
    </div>
  </div>`;
}

async function loadAll() {
  const [setSnap, evSnap, cpSnap, spSnap, bkSnap] = await Promise.all([
    getDoc(doc(db, "event_settings", "config")),
    getDocs(collection(db, "event_items")),
    getDocs(collection(db, "event_coupons")),
    getDocs(collection(db, "event_sponsors")),
    getDocs(query(collection(db, "event_bookings"), orderBy("createdAt", "desc"))).catch(() =>
      getDocs(collection(db, "event_bookings"))
    )
  ]);

  if (setSnap.exists()) {
    S = { ...DEFAULT_EVENT_SETTINGS, ...setSnap.data() };
    if (!S.vercelApiUrl) S.vercelApiUrl = DEFAULT_EVENT_SETTINGS.vercelApiUrl;
    if (!S.logo) S.logo = DEFAULT_EVENT_SETTINGS.logo;
  }
  events = evSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
  coupons = cpSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  sponsors = spSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  bookings = bkSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

function stopScanner() {
  if (qrScanner) {
    qrScanner.stop().catch(() => {});
    qrScanner = null;
  }
}

function startCameraScanner() {
  if (!window.Html5Qrcode) return toast("QR Scanner library not loaded");
  if (!document.getElementById("qr-reader")) return;
  stopScanner();
  qrScanner = new window.Html5Qrcode("qr-reader");
  qrScanner
    .start({ facingMode: "environment" }, { fps: 10, qrbox: 240 }, (decoded) => {
      stopScanner();
      verifyAndCheckIn(decoded);
    })
    .catch((err) => toast("Camera error: " + err));
}

function renderLogin() {
  $("#ev-admin-root").innerHTML = `
    <div class="w" style="max-width:420px;margin:70px auto">
      <form id="login-form" class="card">
        <div class="brand" style="margin-bottom:14px">
          <img src="${esc(resolveImg(S.logo, { thumb: true }))}" alt="" />
          <span>Mercury Events Admin</span>
        </div>
        <h2 style="margin-bottom:6px">Sign in</h2>
        <p style="color:#524b78;font-size:.86rem;margin-bottom:14px">Use your Firebase Admin credentials.</p>
        ${loginErr ? `<div class="msg-err">${esc(loginErr)}</div>` : ""}
        <label>Email<input type="email" name="email" required placeholder="admin@example.com" /></label>
        <label>Password<input type="password" name="password" required placeholder="••••••••" /></label>
        <button class="btn" type="submit" style="width:100%" ${busy ? "disabled" : ""}>${
    busy ? "Signing in..." : "Sign in"
  }</button>
        <div style="margin-top:12px;text-align:center"><a href="/" style="color:var(--p);font-weight:700">← Back to Events Site</a></div>
      </form>
    </div>
  `;
}

function renderDashboard() {
  const paidBookings = bookings.filter((b) => b.status === "paid");
  const totalRevenue = paidBookings.reduce((a, b) => a + Number(b.breakdown?.total || 0), 0);
  const totalTickets = paidBookings.reduce((a, b) => a + Number(b.totalTickets || 0), 0);
  const checkedIn = paidBookings.filter((b) => b.checkedIn).length;

  const couponStats = coupons.map((c) => {
    const matching = paidBookings.filter((b) => b.couponCode === c.id);
    const rev = matching.reduce((a, b) => a + Number(b.breakdown?.netAmount || 0), 0);
    const attended = matching.filter((b) => b.checkedIn).length;
    const tix = matching.reduce((a, b) => a + Number(b.totalTickets || 0), 0);
    const comm = (rev * Number(c.commissionPct || 0)) / 100;
    return { ...c, bookingsCnt: matching.length, tix, attended, rev, comm };
  });

  return `
    <div class="stats-grid">
      <div class="stat-card"><b>${events.length}</b><span>Events</span></div>
      <div class="stat-card"><b>${paidBookings.length}</b><span>Paid Bookings</span></div>
      <div class="stat-card"><b>${totalTickets}</b><span>Passes Sold</span></div>
      <div class="stat-card"><b>₹${totalRevenue.toFixed(0)}</b><span>Gross Revenue</span></div>
      <div class="stat-card"><b>${checkedIn}</b><span>Gate Check-ins</span></div>
      <div class="stat-card"><b>${coupons.length}</b><span>Influencer Coupons</span></div>
    </div>

    <div class="card">
      <h2 style="margin-bottom:10px">Influencer Coupon Performance</h2>
      ${
        couponStats.length
          ? couponStats
              .map(
                (c) => `<div class="row-item">
                  <div>
                    <b>${esc(c.id)}</b> · ${esc(c.influencerName || "Influencer")}
                    <div style="font-size:.82rem;color:#524b78">
                      Bookings: <b>${c.bookingsCnt}</b> · Passes: <b>${c.tix}</b> · Attended (Scanned): <b>${
                  c.attended
                }</b> · Net Sales: <b>₹${c.rev.toFixed(0)}</b> · Commission (${
                  c.commissionPct || 0
                }%): <b>₹${c.comm.toFixed(0)}</b>
                    </div>
                  </div>
                  <span class="badge ${c.active !== false ? "ok" : "danger"}">${
                  c.active !== false ? "Active" : "Paused"
                }</span>
                </div>`
              )
              .join("")
          : `<p style="color:#524b78">No influencer coupons created yet. Go to <b>Influencer Coupons</b> tab to add.</p>`
      }
    </div>
  `;
}

function renderEventsTab() {
  const ev = editEvent || {
    id: "",
    title: "",
    category: "New Year Party",
    subtitle: "",
    description: "",
    date: "2026-12-31",
    startTime: "20:00",
    time: "8:00 PM Onwards",
    venue: "",
    mapLink: "",
    image: "assets/event-default.jpg",
    active: true,
    featured: false,
    soldOut: false,
    slots: [],
    tiers: [{ id: "general", name: "General Entry", price: 499, capacity: 100, sold: 0, soldOut: false }]
  };

  return `
    <form id="event-form" class="card" novalidate style="${ev.id ? "border:2px solid var(--p)" : ""}">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px">
        <h2>${ev.id ? `Edit Event: ${esc(ev.title)}` : "Create New Event"}</h2>
        ${
          !events.length
            ? `<button type="button" class="btn alt sm" data-act="seed-event">Load Sample New Year Event</button>`
            : ""
        }
      </div>
      ${eventFormOk ? `<div class="msg-ok" style="padding:10px;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:10px;margin-bottom:12px">${esc(eventFormOk)}</div>` : ""}
      <input type="hidden" name="id" value="${esc(ev.id)}" />
      <div class="form-grid">
        <label>Event Title<input name="title" required value="${esc(ev.title)}" placeholder="New Year Eve Bash 2027" /></label>
        <label>Category / Tag<input name="category" value="${esc(ev.category || "")}" placeholder="New Year Party / Concert" /></label>
        <label class="full">Subtitle / Highlights<input name="subtitle" value="${esc(ev.subtitle)}" placeholder="Live DJ, Countdown & Dinner" /></label>
        <label class="full">Full Description & Inclusions<textarea name="description" rows="3" placeholder="What is included in this event (entry, food, age limit, rules)...">${esc(
          ev.description || ""
        )}</textarea></label>
        <label>Event Date (For Countdown)<input type="date" name="date" required value="${esc(ev.date)}" /></label>
        <label>Start Time (24h, For Countdown)<input type="time" name="startTime" value="${esc(
          ev.startTime || "20:00"
        )}" /></label>
        <label>Display Time Text<input name="time" required value="${esc(ev.time)}" placeholder="8:00 PM Onwards" /></label>
        <label>Venue<input name="venue" required value="${esc(ev.venue)}" placeholder="Grand Arena, Siddipet" /></label>
        <label class="full">Google Maps Link<input name="mapLink" value="${esc(ev.mapLink)}" placeholder="https://maps.google.com/..." /></label>
        ${imgField("image", ev.image, "Event Poster (URL or Upload)")}
        ${imgField("menuImage", ev.menuImage || "", "Food Menu Card Image (Optional — e.g. for VIP Pass)")}
        <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" name="active" ${
          ev.active !== false ? "checked" : ""
        } style="width:auto" /> Event Active (Visible for booking)</label>
        <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" name="featured" ${
          ev.featured ? "checked" : ""
        } style="width:auto" /> Featured in Hero</label>
        <label style="display:flex;align-items:center;gap:8px;color:var(--danger)"><input type="checkbox" name="soldOut" ${
          ev.soldOut ? "checked" : ""
        } style="width:auto" /> Mark Entire Event as Sold Out</label>
      </div>

      <h3 style="margin:16px 0 6px">Day & Time Slots (Optional — for multi-day or multi-slot events)</h3>
      <div id="slots-box">
        ${(ev.slots || [])
          .map(
            (sl, idx) => `<div class="row-item slot-edit-row" data-slot-idx="${idx}" style="background:#faf8ff;padding:10px;border-radius:10px;margin-bottom:8px">
              <input placeholder="Slot Label (e.g. Dec 31 · Evening)" class="s-label" value="${esc(sl.label)}" style="flex:2;min-width:160px" required />
              <input type="date" class="s-date" value="${esc(sl.date || ev.date)}" style="flex:1;min-width:120px" />
              <input placeholder="Time (8 PM - 1 AM)" class="s-time" value="${esc(sl.time || "")}" style="flex:1;min-width:110px" />
              <input type="number" min="1" placeholder="Capacity" class="s-cap" value="${esc(sl.capacity || 100)}" style="flex:1;min-width:85px" required />
              <input type="number" min="0" placeholder="Sold" class="s-sold" value="${esc(sl.sold || 0)}" style="flex:1;min-width:75px" />
              <label class="soldout-flag"><input type="checkbox" class="s-soldout" ${sl.soldOut ? "checked" : ""} />Sold Out</label>
              <button type="button" class="btn sm danger" data-rm-slot="${idx}">✕</button>
            </div>`
          )
          .join("")}
      </div>
      <button type="button" class="btn alt sm" data-act="add-slot" style="margin-bottom:10px">+ Add Day / Time Slot</button>

      <h3 style="margin:12px 0 8px">Ticket Tiers</h3>
      <div id="tiers-box">
        ${(ev.tiers || [])
          .map(
            (t, idx) => `<div class="row-item tier-edit-row" data-tier-idx="${idx}" style="background:#faf8ff;padding:10px;border-radius:10px;margin-bottom:8px">
              <input placeholder="Tier Name (e.g. VIP)" class="t-name" value="${esc(t.name)}" style="flex:2;min-width:140px" required />
              <input type="number" min="0" placeholder="Price ₹" class="t-price" value="${esc(t.price)}" style="flex:1;min-width:90px" required />
              <input type="number" min="1" placeholder="Capacity" class="t-cap" value="${esc(t.capacity)}" style="flex:1;min-width:90px" required />
              <input type="number" min="0" placeholder="Sold" class="t-sold" value="${esc(t.sold || 0)}" style="flex:1;min-width:80px" />
              <label class="soldout-flag"><input type="checkbox" class="t-soldout" ${t.soldOut ? "checked" : ""} />Sold Out</label>
              <button type="button" class="btn sm danger" data-rm-tier="${idx}">✕</button>
            </div>`
          )
          .join("")}
      </div>
      ${eventFormErr ? `<div class="msg-err">${esc(eventFormErr)}</div>` : ""}
      <div style="display:flex;gap:10px;margin-top:10px;flex-wrap:wrap">
        <button type="button" class="btn alt sm" data-act="add-tier">+ Add Ticket Tier</button>
        <button type="button" class="btn" data-act="save-event">${ev.id ? "Save Event" : "Create Event"}</button>
        ${ev.id ? `<button type="button" class="btn alt" data-act="cancel-ev">Cancel</button>` : ""}
      </div>
    </form>

    <div class="card">
      <h2 style="margin-bottom:10px">All Events (${events.length})</h2>
      ${
        events.length
          ? events
              .map(
                (e) => `<div class="row-item">
                  <div style="display:flex;align-items:center;gap:12px">
                    ${
                      e.image
                        ? `<img src="${esc(resolveImg(e.image, { thumb: true }))}" style="width:54px;height:54px;object-fit:contain;border-radius:8px;border:1px solid var(--line);background:#fff" />`
                        : ""
                    }
                    <div>
                      <b>${esc(e.title)}</b>
                      <span class="badge ${e.active !== false ? "ok" : "danger"}">${
                  e.active !== false ? "Active" : "Hidden"
                }</span>
                      ${e.soldOut ? '<span class="badge danger">Sold Out</span>' : ""}
                      ${e.featured ? '<span class="badge">Hero</span>' : ""}
                      <div style="font-size:.82rem;color:#524b78">${esc(e.date)} · ${esc(e.venue)} · ${
                  (e.tiers || []).length
                } tier(s) · Sold: ${(e.tiers || []).reduce((a, t) => a + Number(t.sold || 0), 0)}/${(e.tiers || []).reduce((a, t) => a + Number(t.capacity || 0), 0)}</div>
                    </div>
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap">
                    <button class="btn sm alt" data-toggle-soldout="${esc(e.id)}">${
                  e.soldOut ? "Reopen Sales" : "Mark Sold Out"
                }</button>
                    <button class="btn sm alt" data-toggle-active="${esc(e.id)}">${
                  e.active !== false ? "Hide" : "Show"
                }</button>
                    <button class="btn sm alt" data-dup-ev="${esc(e.id)}">Duplicate</button>
                    <button class="btn sm" data-edit-ev="${esc(e.id)}">Edit</button>
                    <button class="btn sm danger" data-del-ev="${esc(e.id)}">Delete</button>
                  </div>
                </div>`
              )
              .join("")
          : `<p style="color:#524b78">No events saved in Firestore yet. Create one above!</p>`
      }
    </div>
  `;
}

function renderCouponsTab() {
  const c = editCoupon || {
    id: "",
    influencerName: "",
    influencerPhone: "",
    discountType: "percent",
    discountValue: 10,
    commissionPct: 10,
    maxUses: 100,
    expiryDate: "",
    eventId: "ALL",
    active: true
  };

  return `
    <form id="coupon-form" class="card" novalidate style="${c.id ? "border:2px solid var(--p)" : ""}">
      <h2 style="margin-bottom:12px">${c.id ? `Edit Coupon: ${esc(c.id)}` : "Create Influencer Coupon"}</h2>
      ${couponFormOk ? `<div class="msg-ok" style="padding:10px;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:10px;margin-bottom:12px">${esc(couponFormOk)}</div>` : ""}
      ${couponFormErr ? `<div class="msg-err" style="margin-bottom:12px">${esc(couponFormErr)}</div>` : ""}
      <div class="form-grid">
        <label>Coupon Code<input name="code" required value="${esc(c.id)}" ${
    c.id ? "readonly" : ""
  } placeholder="NEWYEAR20" style="text-transform:uppercase" /></label>
        <label>Influencer Name<input name="influencerName" required value="${esc(c.influencerName)}" placeholder="Ravi Teja" /></label>
        <label>Influencer Phone<input name="influencerPhone" value="${esc(c.influencerPhone)}" placeholder="+91 ..." /></label>
        <label>Event Scope
          <select name="eventId">
            <option value="ALL" ${c.eventId === "ALL" ? "selected" : ""}>All Events</option>
            ${events
              .map(
                (e) =>
                  `<option value="${esc(e.id)}" ${c.eventId === e.id ? "selected" : ""}>${esc(
                    e.title
                  )}</option>`
              )
              .join("")}
          </select>
        </label>
        <label>Discount Type
          <select name="discountType">
            <option value="percent" ${c.discountType !== "flat" ? "selected" : ""}>Percentage (%)</option>
            <option value="flat" ${c.discountType === "flat" ? "selected" : ""}>Flat Amount (₹)</option>
          </select>
        </label>
        <label>Discount Value<input type="number" min="0" name="discountValue" required value="${esc(c.discountValue)}" /></label>
        <label>Influencer Commission (%)<input type="number" min="0" step="0.5" name="commissionPct" value="${esc(
          c.commissionPct || 0
        )}" /></label>
        <label>Max Uses<input type="number" min="1" name="maxUses" value="${esc(c.maxUses || 100)}" /></label>
        <label>Expiry Date (Optional)<input type="date" name="expiryDate" value="${esc(c.expiryDate || "")}" /></label>
        <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" name="active" ${
          c.active !== false ? "checked" : ""
        } style="width:auto" /> Active</label>
      </div>
      <div style="display:flex;gap:10px;margin-top:10px;flex-wrap:wrap">
        <button class="btn" type="button" data-act="save-coupon">${c.id ? "Save Coupon" : "Create Coupon"}</button>
        ${c.id ? `<button type="button" class="btn alt" data-act="cancel-cp">Cancel</button>` : ""}
      </div>
    </form>

    <div class="card">
      <h2 style="margin-bottom:10px">All Influencer Coupons (${coupons.length})</h2>
      ${
        coupons.length
          ? coupons
              .map((cp) => {
                const matched = bookings.filter((b) => b.status === "paid" && b.couponCode === cp.id);
                const scanned = matched.filter((b) => b.checkedIn).length;
                const expired = cp.expiryDate && new Date(cp.expiryDate) < new Date();
                return `<div class="row-item">
                  <div>
                    <b>${esc(cp.id)}</b> · ${esc(cp.influencerName)} (${
                  cp.discountType === "flat" ? `₹${cp.discountValue} OFF` : `${cp.discountValue}% OFF`
                })
                    <span class="badge ${cp.active !== false && !expired ? "ok" : "danger"}">${
                  expired ? "Expired" : cp.active !== false ? "Active" : "Paused"
                }</span>
                    <div style="font-size:.82rem;color:#524b78">
                      Bookings: <b>${matched.length}</b> · Uses: <b>${Number(cp.usedCount || 0)}/${Number(cp.maxUses || "∞")}</b> · Scanned Attended: <b>${scanned}</b> · Commission: <b>${
                  cp.commissionPct || 0
                }%</b>
                    </div>
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap">
                    <button class="btn sm alt" data-toggle-cp="${esc(cp.id)}">${
                  cp.active !== false ? "Pause" : "Activate"
                }</button>
                    <button class="btn sm" data-edit-cp="${esc(cp.id)}">Edit</button>
                    <button class="btn sm danger" data-del-cp="${esc(cp.id)}">Delete</button>
                  </div>
                </div>`;
              })
              .join("")
          : `<p style="color:#524b78">No coupons yet. Create one above.</p>`
      }
    </div>
  `;
}

function renderSponsorsTab() {
  const sp = editSponsor || { id: "", name: "", logo: "", link: "" };
  return `
    <form id="sponsor-form" class="card" novalidate style="${sp.id ? "border:2px solid var(--p)" : ""}">
      <h2 style="margin-bottom:12px">${sp.id ? `Edit Sponsor: ${esc(sp.name)}` : "Add Sponsor"}</h2>
      ${sponsorFormOk ? `<div class="msg-ok" style="padding:10px;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:10px;margin-bottom:12px">${esc(sponsorFormOk)}</div>` : ""}
      ${sponsorFormErr ? `<div class="msg-err" style="margin-bottom:12px">${esc(sponsorFormErr)}</div>` : ""}
      <input type="hidden" name="id" value="${esc(sp.id)}" />
      <div class="form-grid">
        <label>Sponsor Name<input name="name" required value="${esc(sp.name)}" placeholder="Brand Name" /></label>
        <label>Website Link (Optional)<input name="link" value="${esc(sp.link)}" placeholder="https://..." /></label>
        ${imgField("logo", sp.logo, "Sponsor Logo (URL or Upload)")}
      </div>
      <div style="display:flex;gap:10px;margin-top:10px;flex-wrap:wrap">
        <button class="btn" type="button" data-act="save-sponsor">${sp.id ? "Save Sponsor" : "Add Sponsor"}</button>
        ${sp.id ? `<button type="button" class="btn alt" data-act="cancel-sp">Cancel</button>` : ""}
      </div>
    </form>

    <div class="card">
      <h2 style="margin-bottom:10px">All Sponsors (${sponsors.length})</h2>
      ${
        sponsors.length
          ? sponsors
              .map(
                (x) => `<div class="row-item">
                  <div style="display:flex;align-items:center;gap:12px">
                    ${
                      x.logo
                        ? `<img src="${esc(resolveImg(x.logo, { thumb: true }))}" style="height:44px;max-width:90px;object-fit:contain">`
                        : ""
                    }
                    <b>${esc(x.name)}</b>
                  </div>
                  <div style="display:flex;gap:6px">
                    <button class="btn sm" data-edit-sp="${esc(x.id)}">Edit</button>
                    <button class="btn sm danger" data-del-sp="${esc(x.id)}">Delete</button>
                  </div>
                </div>`
              )
              .join("")
          : `<p style="color:#524b78">No sponsors added yet.</p>`
      }
    </div>
  `;
}

function renderBookingsTab() {
  const q = searchBooking.trim().toLowerCase();
  const filtered = bookings.filter((b) => {
    if (filterEventId !== "ALL" && b.eventId !== filterEventId) return false;
    if (!q) return true;
    return [b.passCode, b.customer?.name, b.customer?.phone, b.customer?.email, b.couponCode]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });

  return `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px">
        <h2>Bookings (${filtered.length})</h2>
        <button class="btn sm alt" data-act="export-csv">Export CSV</button>
      </div>
      <div class="form-grid" style="margin-bottom:12px">
        <input id="bk-search" value="${esc(searchBooking)}" placeholder="Search name, phone, pass code, coupon..." />
        <select id="bk-event-filter">
          <option value="ALL">All Events</option>
          ${events
            .map(
              (e) =>
                `<option value="${esc(e.id)}" ${filterEventId === e.id ? "selected" : ""}>${esc(
                  e.title
                )}</option>`
            )
            .join("")}
        </select>
      </div>
      ${
        filtered.length
          ? filtered
              .map(
                (b) => `<div class="row-item">
                  <div>
                    <b>${esc(b.customer?.name)}</b> · ${esc(b.customer?.phone)} · <span class="badge">${esc(
                  b.passCode
                )}</span>
                    <span class="badge ${b.checkedIn ? "warn" : "ok"}">${
                  b.checkedIn ? "Checked-In" : "Paid"
                }</span>
                    <div style="font-size:.82rem;color:#524b78">
                      ${esc(b.eventTitle)}${b.slotLabel ? ` · ${esc(b.slotLabel)}` : ""} · ${b.totalTickets} Pass(es) · ₹${Number(
                  b.breakdown?.total || 0
                ).toFixed(2)} ${b.couponCode ? `· Coupon: <b>${esc(b.couponCode)}</b>` : ""}${
                  b.razorpayPaymentId ? ` · Pay ID: <b>${esc(b.razorpayPaymentId)}</b>` : ""
                }
                    </div>
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap">
                    <a class="btn sm alt" href="/pass?id=${encodeURIComponent(b.id)}" target="_blank">Pass ↗</a>
                    <button class="btn sm" data-checkin-id="${esc(b.id)}">${
                  b.checkedIn ? "Undo Check-In" : "Mark Checked-In"
                }</button>
                    <button class="btn sm danger" data-del-bk="${esc(b.id)}">Delete</button>
                  </div>
                </div>`
              )
              .join("")
          : `<p style="color:#524b78">No matching bookings found.</p>`
      }
    </div>
  `;
}

function renderScannerTab() {
  return `
    <div class="card">
      <h2 style="margin-bottom:8px">Gate QR Pass Scanner</h2>
      <p style="color:#524b78;font-size:.88rem;margin-bottom:12px">
        Scan the customer's QR code with your phone camera or enter their Pass Code (e.g. <b>MMM-A1B2C3</b>).
      </p>
      <label style="max-width:340px;margin-bottom:12px">Verify Only For Event (Optional)
        <select id="scanner-event-filter">
          <option value="ALL" ${scannerEventId === "ALL" ? "selected" : ""}>All Events</option>
          ${events
            .map(
              (e) =>
                `<option value="${esc(e.id)}" ${scannerEventId === e.id ? "selected" : ""}>${esc(
                  e.title
                )}</option>`
            )
            .join("")}
        </select>
      </label>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
        <button class="btn sm" data-act="start-cam">Start Camera Scanner</button>
        <button class="btn alt sm" data-act="stop-cam">Stop Camera</button>
      </div>
      <div id="qr-reader"></div>
      <form id="manual-scan-form" style="display:flex;gap:8px;margin-top:12px">
        <input name="code" placeholder="Enter Pass Code (MMM-...) or Booking ID" required style="text-transform:uppercase" />
        <button class="btn sm" type="submit">Verify Pass</button>
      </form>
      ${
        scanResult
          ? `<div class="card" style="margin-top:14px;border-color:${
              scanResult.ok ? "var(--ok)" : "var(--danger)"
            };background:${scanResult.ok ? "#ecfdf5" : "#fef2f2"}">
              <h3>${esc(scanResult.title)}</h3>
              <p style="margin-top:6px">${esc(scanResult.message)}</p>
            </div>`
          : ""
      }
    </div>
  `;
}

function renderSettingsTab() {
  return `
    <form id="ev-settings-form" class="card" novalidate>
      <h2 style="margin-bottom:12px">Events, Razorpay, Commission & GST Settings</h2>
      ${settingsFormOk ? `<div class="msg-ok" style="padding:10px;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:10px;margin-bottom:12px">${esc(settingsFormOk)}</div>` : ""}
      ${settingsFormErr ? `<div class="msg-err" style="margin-bottom:12px">${esc(settingsFormErr)}</div>` : ""}
      <div class="form-grid">
        <label>Brand Name<input name="brandName" value="${esc(S.brandName)}" /></label>
        <label>Brand Tagline<input name="brandTagline" value="${esc(S.brandTagline)}" /></label>
        <label>Theme Color<input type="color" name="color" value="${esc(S.color || "#5b10d6")}" style="height:42px" /></label>
        ${imgField("logo", S.logo, "Brand Logo (URL or Upload)")}
        <label>Hero Badge<input name="heroBadge" value="${esc(S.heroBadge)}" /></label>
        <label>Hero Title<input name="heroTitle" value="${esc(S.heroTitle)}" /></label>
        <label class="full">Hero Subtext<textarea name="heroSubtext" rows="2">${esc(S.heroSubtext)}</textarea></label>
        ${imgField("heroImage", S.heroImage, "Home Page Hero Banner Image (URL or Upload)")}
        <label>Razorpay / Platform Fee (%)<input type="number" step="0.1" name="platformFeePct" value="${esc(
          S.platformFeePct
        )}" /></label>
        <label>GST (%)<input type="number" step="0.1" name="gstPct" value="${esc(S.gstPct)}" /></label>
        <label>GST Calculation Mode
          <select name="gstMode">
            <option value="fee" ${S.gstMode !== "total" ? "selected" : ""}>GST on Platform Fee only (Recommended)</option>
            <option value="total" ${S.gstMode === "total" ? "selected" : ""}>GST on Ticket + Platform Fee</option>
          </select>
        </label>
        <label>Razorpay Key ID<input name="razorpayKeyId" value="${esc(S.razorpayKeyId)}" placeholder="rzp_live_..." /></label>
        <label class="full">Vercel Backend API URL<input name="vercelApiUrl" value="${esc(
          S.vercelApiUrl || DEFAULT_EVENT_SETTINGS.vercelApiUrl
        )}" placeholder="https://website-vercel-api.vercel.app" /></label>
        <label>Support WhatsApp (digits with country code)<input name="whatsapp" value="${esc(S.whatsapp)}" placeholder="919490957769" /></label>
        <label>Support Call Phone Number (Shown in Footer & Call Button)<input name="supportPhone" value="${esc(S.supportPhone || "")}" placeholder="+91 94909 57769" /></label>
        <label class="full">Support Email<input name="email" value="${esc(S.email)}" /></label>
        <label>Instagram URL (Floating Icon)<input name="instagram" value="${esc(S.instagram || "")}" placeholder="https://instagram.com/..." /></label>
        <label>YouTube URL (Floating Icon)<input name="youtube" value="${esc(S.youtube || "")}" placeholder="https://youtube.com/..." /></label>
        <label>Facebook URL (Floating Icon)<input name="facebook" value="${esc(S.facebook || "")}" placeholder="https://facebook.com/..." /></label>
        <label>X / Twitter URL (Floating Icon)<input name="twitter" value="${esc(S.twitter || "")}" placeholder="https://x.com/..." /></label>
        <label class="full">Main Website URL<input name="website" value="${esc(S.website || "")}" placeholder="https://mercurymarketingmedia.co.in/" /></label>
        <label>Cloudinary Cloud Name<input name="cloudinaryCloudName" value="${esc(S.cloudinaryCloudName)}" /></label>
        <label>Cloudinary Upload Preset<input name="cloudinaryUploadPreset" value="${esc(
          S.cloudinaryUploadPreset
        )}" /></label>
      </div>
      <button class="btn" type="button" data-act="save-settings" style="margin-top:12px">Save Settings</button>
    </form>
  `;
}

function renderAdmin() {
  document.documentElement.style.setProperty("--p", S.color || "#5b10d6");
  if (!user) return renderLogin();

  const tabs = [
    ["dashboard", "Dashboard"],
    ["events", "Events"],
    ["coupons", "Influencer Coupons"],
    ["sponsors", "Sponsors"],
    ["bookings", "Bookings"],
    ["scanner", "QR Scanner"],
    ["settings", "Fees & Settings"]
  ];

  let body = "";
  if (tab === "dashboard") body = renderDashboard();
  else if (tab === "events") body = renderEventsTab();
  else if (tab === "coupons") body = renderCouponsTab();
  else if (tab === "sponsors") body = renderSponsorsTab();
  else if (tab === "bookings") body = renderBookingsTab();
  else if (tab === "scanner") body = renderScannerTab();
  else if (tab === "settings") body = renderSettingsTab();

  $("#ev-admin-root").innerHTML = `
    <header>
      <div class="w head-row">
        <div class="brand">
          <img src="${esc(resolveImg(S.logo, { thumb: true }))}" alt="" />
          <span>Events Admin<small>${esc(user.email)}</small></span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <a class="btn alt sm" href="/" target="_blank">View Events Site ↗</a>
          <button class="btn danger sm" data-act="logout">Sign out</button>
        </div>
      </div>
    </header>
    <div class="w" style="padding-bottom:40px">
      <div class="tabs">
        ${tabs
          .map(
            ([id, label]) =>
              `<button class="btn sm ${tab === id ? "" : "alt"}" data-tab="${id}">${label}</button>`
          )
          .join("")}
      </div>
      ${body}
    </div>
    <button type="button" class="admin-qr-fab" data-act="quick-scan" title="Quick Scan QR Pass">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7V5a2 2 0 012-2h2M17 3h2a2 2 0 012 2v2M21 17v2a2 2 0 01-2 2h-2M7 21H5a2 2 0 01-2-2v-2"/><rect x="7" y="7" width="4" height="4"/><rect x="13" y="7" width="4" height="4"/><rect x="7" y="13" width="4" height="4"/><path d="M13 13h4v4h-4z"/></svg>
      Scan QR
    </button>
  `;
}

async function verifyAndCheckIn(rawText) {
  let id = rawText.trim();
  let code = rawText.trim().toUpperCase();
  try {
    const parsed = JSON.parse(rawText);
    if (parsed.id) id = parsed.id;
    if (parsed.code) code = parsed.code.toUpperCase();
  } catch {}

  const found = bookings.find((b) => b.id === id || (b.passCode || "").toUpperCase() === code);
  if (!found) {
    scanResult = { ok: false, title: "INVALID PASS ❌", message: `No paid booking found for: ${rawText}` };
    return renderAdmin();
  }
  if (found.status !== "paid") {
    scanResult = { ok: false, title: "UNPAID BOOKING ❌", message: `Booking status: ${found.status}` };
    return renderAdmin();
  }
  if (scannerEventId !== "ALL" && found.eventId !== scannerEventId) {
    scanResult = {
      ok: false,
      title: "WRONG EVENT PASS ⚠️",
      message: `This pass is for "${found.eventTitle}", not the selected gate event.`
    };
    return renderAdmin();
  }
  if (found.checkedIn) {
    scanResult = {
      ok: false,
      title: "ALREADY CHECKED IN ⚠️",
      message: `${found.customer?.name} (${found.passCode}) already entered!`
    };
    return renderAdmin();
  }

  await updateDoc(doc(db, "event_bookings", found.id), {
    checkedIn: true,
    checkedInAt: serverTimestamp()
  });
  found.checkedIn = true;
  const tierSummary = (found.items || []).map((i) => `${i.name} ×${i.qty}`).join(", ");
  scanResult = {
    ok: true,
    title: "VALID PASS — ENTRY GRANTED ✅",
    message: `${found.customer?.name} · ${found.totalTickets} Pass(es) [${tierSummary}] · ${found.eventTitle}${
      found.slotLabel ? ` (${found.slotLabel})` : ""
    } · ${found.passCode}`
  };
  toast("Checked-In successfully!");
  renderAdmin();
}

async function handleSaveEvent(f) {
  if (!f) return;
  const fd = new FormData(f);
  eventFormErr = "";
  eventFormOk = "";

  const title = (fd.get("title") || "").toString().trim();
  const date = (fd.get("date") || "").toString().trim();
  const time = (fd.get("time") || "").toString().trim();
  const venue = (fd.get("venue") || "").toString().trim();

  if (!title || !date || !time || !venue) {
    const missing = !title ? "Event Title" : !date ? "Event Date" : !time ? "Display Time Text" : "Venue";
    eventFormErr = `Please fill in "${missing}" above before saving.`;
    toast(eventFormErr);
    renderAdmin();
    const targetField = f.querySelector(`[name="${!title ? "title" : !date ? "date" : !time ? "time" : "venue"}"]`);
    targetField?.scrollIntoView({ behavior: "smooth", block: "center" });
    targetField?.focus();
    return;
  }

  const saveBtn = f.querySelector('[data-act="save-event"], button[type="submit"]');
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving...";
  }
  toast("Saving event...");

  try {
    const slots = [...f.querySelectorAll(".slot-edit-row")]
      .map((row, idx) => {
        const label = row.querySelector(".s-label").value.trim();
        return {
          id: label.toLowerCase().replace(/[^a-z0-9]+/g, "-") || `slot-${idx}`,
          label,
          date: row.querySelector(".s-date").value || date,
          time: row.querySelector(".s-time").value.trim(),
          capacity: Math.max(0, Number(row.querySelector(".s-cap").value || 0)),
          sold: Math.max(0, Number(row.querySelector(".s-sold").value || 0)),
          soldOut: Boolean(row.querySelector(".s-soldout")?.checked)
        };
      })
      .filter((s) => s.label);

    const tiers = [...f.querySelectorAll(".tier-edit-row")]
      .map((row, idx) => {
        const name = row.querySelector(".t-name").value.trim();
        return {
          id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || `tier-${idx}`,
          name,
          price: Math.max(0, Number(row.querySelector(".t-price").value || 0)),
          capacity: Math.max(0, Number(row.querySelector(".t-cap").value || 0)),
          sold: Math.max(0, Number(row.querySelector(".t-sold").value || 0)),
          soldOut: Boolean(row.querySelector(".t-soldout")?.checked)
        };
      })
      .filter((t) => t.name);

    if (!tiers.length) {
      eventFormErr = "Add at least 1 ticket tier.";
      toast(eventFormErr);
      return renderAdmin();
    }

    const id = (fd.get("id") || "").toString().trim() || `ev-${Date.now()}`;
    const payload = {
      title,
      category: (fd.get("category") || "").toString().trim(),
      subtitle: (fd.get("subtitle") || "").toString().trim(),
      description: (fd.get("description") || "").toString().trim(),
      date,
      startTime: (fd.get("startTime") || "").toString() || "20:00",
      time,
      venue,
      mapLink: (fd.get("mapLink") || "").toString().trim(),
      image: (fd.get("image") || "").toString().trim(),
      menuImage: (fd.get("menuImage") || "").toString().trim(),
      active: Boolean(f.querySelector('[name="active"]')?.checked),
      featured: Boolean(f.querySelector('[name="featured"]')?.checked),
      soldOut: Boolean(f.querySelector('[name="soldOut"]')?.checked),
      slots,
      tiers
    };

    await setDoc(doc(db, "event_items", id), payload);
    editEvent = null;
    clearPublicCache();
    await loadAll();
    eventFormOk = `Saved "${payload.title}" successfully!`;
    toast("Event saved!");
    renderAdmin();
  } catch (err) {
    eventFormErr = err.message || "Could not save event";
    toast("Save error: " + eventFormErr);
    renderAdmin();
  }
}

async function handleSaveCoupon(f) {
  if (!f) return;
  const fd = new FormData(f);
  couponFormErr = "";
  couponFormOk = "";

  const code = (fd.get("code") || "").toString().trim().toUpperCase();
  const influencerName = (fd.get("influencerName") || "").toString().trim();
  const discountType = (fd.get("discountType") || "percent").toString();
  const discountValue = Math.max(0, Number(fd.get("discountValue") || 0));
  const commissionPct = Math.max(0, Math.min(100, Number(fd.get("commissionPct") || 0)));

  if (!code || !influencerName) {
    couponFormErr = !code ? "Please enter a Coupon Code (e.g. NEWYEAR20)." : "Please enter the Influencer Name.";
    toast(couponFormErr);
    renderAdmin();
    return;
  }
  if (discountType === "percent" && discountValue > 100) {
    couponFormErr = "Percentage discount cannot exceed 100%.";
    toast(couponFormErr);
    renderAdmin();
    return;
  }

  const btn = f.querySelector('[data-act="save-coupon"], button[type="submit"]');
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Saving...";
  }
  try {
    const payload = {
      influencerName,
      influencerPhone: (fd.get("influencerPhone") || "").toString().trim(),
      eventId: (fd.get("eventId") || "ALL").toString(),
      discountType,
      discountValue,
      commissionPct,
      maxUses: Math.max(0, Number(fd.get("maxUses") || 0)),
      expiryDate: (fd.get("expiryDate") || "").toString(),
      active: Boolean(f.querySelector('[name="active"]')?.checked)
    };
    await setDoc(doc(db, "event_coupons", code), payload, { merge: true });
    editCoupon = null;
    await loadAll();
    couponFormOk = `Coupon "${code}" saved successfully!`;
    toast("Coupon saved!");
    renderAdmin();
  } catch (err) {
    couponFormErr = err.message || "Could not save coupon";
    toast("Save error: " + couponFormErr);
    renderAdmin();
  }
}

async function handleSaveSponsor(f) {
  if (!f) return;
  const fd = new FormData(f);
  sponsorFormErr = "";
  sponsorFormOk = "";

  const name = (fd.get("name") || "").toString().trim();
  if (!name) {
    sponsorFormErr = "Please enter the Sponsor Name before saving.";
    toast(sponsorFormErr);
    renderAdmin();
    f.querySelector('[name="name"]')?.focus();
    return;
  }

  const btn = f.querySelector('[data-act="save-sponsor"], button[type="submit"]');
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Saving...";
  }
  toast("Saving sponsor...");
  try {
    const id = (fd.get("id") || "").toString().trim() || `sp-${Date.now()}`;
    const payload = {
      name,
      link: (fd.get("link") || "").toString().trim(),
      logo: (fd.get("logo") || "").toString().trim()
    };
    await setDoc(doc(db, "event_sponsors", id), payload);
    editSponsor = null;
    clearPublicCache();
    await loadAll();
    sponsorFormOk = `Sponsor "${name}" saved successfully!`;
    toast("Sponsor saved!");
    renderAdmin();
  } catch (err) {
    sponsorFormErr = err.message || "Could not save sponsor";
    toast("Save error: " + sponsorFormErr);
    renderAdmin();
  }
}

async function handleSaveSettings(f) {
  if (!f) return;
  const fd = new FormData(f);
  settingsFormErr = "";
  settingsFormOk = "";

  const btn = f.querySelector('[data-act="save-settings"], button[type="submit"]');
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Saving...";
  }
  try {
    const next = {
      ...S,
      brandName: (fd.get("brandName") || "").toString().trim(),
      brandTagline: (fd.get("brandTagline") || "").toString().trim(),
      color: (fd.get("color") || S.color || "#5b10d6").toString(),
      logo: (fd.get("logo") || "").toString().trim(),
      heroBadge: (fd.get("heroBadge") || "").toString().trim(),
      heroTitle: (fd.get("heroTitle") || "").toString().trim(),
      heroSubtext: (fd.get("heroSubtext") || "").toString().trim(),
      heroImage: (fd.get("heroImage") || "").toString().trim(),
      platformFeePct: Math.max(0, Number(fd.get("platformFeePct") || 0)),
      gstPct: Math.max(0, Number(fd.get("gstPct") || 0)),
      gstMode: (fd.get("gstMode") || "fee").toString(),
      razorpayKeyId: (fd.get("razorpayKeyId") || "").toString().trim(),
      vercelApiUrl: (fd.get("vercelApiUrl") || "").toString().trim(),
      whatsapp: (fd.get("whatsapp") || "").toString().trim(),
      supportPhone: (fd.get("supportPhone") || "").toString().trim(),
      email: (fd.get("email") || "").toString().trim(),
      instagram: (fd.get("instagram") || "").toString().trim(),
      youtube: (fd.get("youtube") || "").toString().trim(),
      facebook: (fd.get("facebook") || "").toString().trim(),
      twitter: (fd.get("twitter") || "").toString().trim(),
      website: (fd.get("website") || "").toString().trim(),
      cloudinaryCloudName: (fd.get("cloudinaryCloudName") || "").toString().trim(),
      cloudinaryUploadPreset: (fd.get("cloudinaryUploadPreset") || "").toString().trim()
    };
    await setDoc(doc(db, "event_settings", "config"), next);
    S = next;
    clearPublicCache();
    settingsFormOk = "Settings saved successfully!";
    toast("Settings saved!");
    renderAdmin();
  } catch (err) {
    settingsFormErr = err.message || "Could not save settings";
    toast("Save error: " + settingsFormErr);
    renderAdmin();
  }
}

document.addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const d = b.dataset;

  try {
    if (d.clearImg) {
      const fieldName = d.clearImg;
      const form = b.closest("form");
      const input = form?.querySelector(`input[name="${fieldName}"]`);
      const fileInput = form?.querySelector(`input[data-upload-for="${fieldName}"]`);
      const previewWrap = b.closest(".img-field")?.querySelector(".img-preview");
      if (input) input.value = "";
      if (fileInput) fileInput.value = "";
      previewWrap?.querySelector("img")?.remove();
      if (previewWrap && !previewWrap.querySelector("span")) {
        const span = document.createElement("span");
        span.style.cssText = "color:#524b78;font-size:.82rem";
        span.textContent = "No image";
        previewWrap.prepend(span);
      }
      toast("Image cleared. Click Save to apply.");
      return;
    }

    if (d.tab) {
      stopScanner();
      tab = d.tab;
      scanResult = null;
      renderAdmin();
      return;
    }
    if (d.act === "logout") {
      stopScanner();
      await signOut(auth);
      return;
    }
    if (d.act === "seed-event") {
      const sample = SAMPLE_EVENTS[0];
      const { id, ...rest } = sample;
      await setDoc(doc(db, "event_items", id), rest);
      clearPublicCache();
      await loadAll();
      toast("Sample New Year Event created!");
      return renderAdmin();
    }
    if (d.act === "add-slot") {
      const box = $("#slots-box");
      const idx = box.children.length;
      box.insertAdjacentHTML(
        "beforeend",
        `<div class="row-item slot-edit-row" data-slot-idx="${idx}" style="background:#faf8ff;padding:10px;border-radius:10px;margin-bottom:8px">
          <input placeholder="Slot Label (e.g. Dec 31 · Evening)" class="s-label" style="flex:2;min-width:160px" required />
          <input type="date" class="s-date" style="flex:1;min-width:120px" />
          <input placeholder="Time (8 PM - 1 AM)" class="s-time" style="flex:1;min-width:110px" />
          <input type="number" min="1" placeholder="Capacity" class="s-cap" value="100" style="flex:1;min-width:85px" required />
          <input type="number" min="0" placeholder="Sold" class="s-sold" value="0" style="flex:1;min-width:75px" />
          <label class="soldout-flag"><input type="checkbox" class="s-soldout" />Sold Out</label>
          <button type="button" class="btn sm danger" data-rm-slot="${idx}">✕</button>
        </div>`
      );
      return;
    }
    if (d.rmSlot !== undefined) {
      b.closest(".slot-edit-row")?.remove();
      return;
    }
    if (d.act === "add-tier") {
      const box = $("#tiers-box");
      const idx = box.children.length;
      box.insertAdjacentHTML(
        "beforeend",
        `<div class="row-item tier-edit-row" data-tier-idx="${idx}" style="background:#faf8ff;padding:10px;border-radius:10px;margin-bottom:8px">
          <input placeholder="Tier Name" class="t-name" style="flex:2;min-width:140px" required />
          <input type="number" min="0" placeholder="Price ₹" class="t-price" style="flex:1;min-width:90px" required />
          <input type="number" min="1" placeholder="Capacity" class="t-cap" style="flex:1;min-width:90px" required />
          <input type="number" min="0" placeholder="Sold" class="t-sold" value="0" style="flex:1;min-width:80px" />
          <label class="soldout-flag"><input type="checkbox" class="t-soldout" />Sold Out</label>
          <button type="button" class="btn sm danger" data-rm-tier="${idx}">✕</button>
        </div>`
      );
      return;
    }
    if (d.rmTier !== undefined) {
      const box = $("#tiers-box");
      if (box && box.children.length <= 1) {
        toast("At least 1 ticket tier is required.");
        return;
      }
      b.closest(".tier-edit-row")?.remove();
      return;
    }
    if (d.act === "save-event") {
      await handleSaveEvent(b.closest("form"));
      return;
    }
    if (d.act === "save-coupon") {
      await handleSaveCoupon(b.closest("form"));
      return;
    }
    if (d.act === "save-sponsor") {
      await handleSaveSponsor(b.closest("form"));
      return;
    }
    if (d.act === "save-settings") {
      await handleSaveSettings(b.closest("form"));
      return;
    }
    if (d.toggleSoldout) {
      const ev = events.find((x) => x.id === d.toggleSoldout);
      if (!ev) return;
      const next = !ev.soldOut;
      await updateDoc(doc(db, "event_items", ev.id), { soldOut: next });
      ev.soldOut = next;
      clearPublicCache();
      toast(next ? `"${ev.title}" marked Sold Out!` : `"${ev.title}" reopened for booking!`);
      return renderAdmin();
    }
    if (d.toggleActive) {
      const ev = events.find((x) => x.id === d.toggleActive);
      if (!ev) return;
      const next = ev.active === false;
      await updateDoc(doc(db, "event_items", ev.id), { active: next });
      ev.active = next;
      clearPublicCache();
      toast(next ? `"${ev.title}" is now Active` : `"${ev.title}" is now Hidden`);
      return renderAdmin();
    }
    if (d.dupEv) {
      const ev = events.find((x) => x.id === d.dupEv);
      if (!ev) return;
      const copy = {
        ...ev,
        title: `${ev.title} (Copy)`,
        featured: false,
        soldOut: false,
        slots: (ev.slots || []).map((s) => ({ ...s, sold: 0, soldOut: false })),
        tiers: (ev.tiers || []).map((t) => ({ ...t, sold: 0, soldOut: false }))
      };
      delete copy.id;
      const newId = `ev-${Date.now()}`;
      await setDoc(doc(db, "event_items", newId), copy);
      clearPublicCache();
      await loadAll();
      toast(`Duplicated "${ev.title}"!`);
      return renderAdmin();
    }
    if (d.editEv) {
      eventFormErr = "";
      eventFormOk = "";
      editEvent = events.find((x) => x.id === d.editEv) || null;
      renderAdmin();
      window.scrollTo({ top: 0, behavior: "smooth" });
      if (editEvent) toast(`Editing: ${editEvent.title}`);
      return;
    }
    if (d.act === "cancel-ev") {
      editEvent = null;
      return renderAdmin();
    }
    if (d.delEv) {
      if (!confirm("Delete this event?")) return;
      await deleteDoc(doc(db, "event_items", d.delEv));
      clearPublicCache();
      events = events.filter((x) => x.id !== d.delEv);
      toast("Event deleted");
      return renderAdmin();
    }
    if (d.toggleCp) {
      const cp = coupons.find((x) => x.id === d.toggleCp);
      if (!cp) return;
      const next = cp.active === false;
      await updateDoc(doc(db, "event_coupons", cp.id), { active: next });
      cp.active = next;
      toast(next ? `Coupon ${cp.id} activated` : `Coupon ${cp.id} paused`);
      return renderAdmin();
    }
    if (d.editCp) {
      couponFormErr = "";
      couponFormOk = "";
      editCoupon = coupons.find((x) => x.id === d.editCp) || null;
      renderAdmin();
      window.scrollTo({ top: 0, behavior: "smooth" });
      if (editCoupon) toast(`Editing coupon: ${editCoupon.id}`);
      return;
    }
    if (d.act === "cancel-cp") {
      editCoupon = null;
      couponFormErr = "";
      couponFormOk = "";
      return renderAdmin();
    }
    if (d.delCp) {
      if (!confirm("Delete this coupon?")) return;
      await deleteDoc(doc(db, "event_coupons", d.delCp));
      coupons = coupons.filter((x) => x.id !== d.delCp);
      toast("Coupon deleted");
      return renderAdmin();
    }
    if (d.editSp) {
      sponsorFormErr = "";
      sponsorFormOk = "";
      editSponsor = sponsors.find((x) => x.id === d.editSp) || null;
      renderAdmin();
      window.scrollTo({ top: 0, behavior: "smooth" });
      if (editSponsor) toast(`Editing sponsor: ${editSponsor.name}`);
      return;
    }
    if (d.act === "cancel-sp") {
      editSponsor = null;
      sponsorFormErr = "";
      sponsorFormOk = "";
      return renderAdmin();
    }
    if (d.delSp) {
      if (!confirm("Delete this sponsor?")) return;
      await deleteDoc(doc(db, "event_sponsors", d.delSp));
      clearPublicCache();
      sponsors = sponsors.filter((x) => x.id !== d.delSp);
      toast("Sponsor deleted");
      return renderAdmin();
    }
    if (d.checkinId) {
      const bk = bookings.find((x) => x.id === d.checkinId);
      if (!bk) return;
      const next = !bk.checkedIn;
      await updateDoc(doc(db, "event_bookings", bk.id), {
        checkedIn: next,
        checkedInAt: next ? serverTimestamp() : null
      });
      bk.checkedIn = next;
      toast(next ? "Marked Checked-In" : "Check-In undone");
      return renderAdmin();
    }
    if (d.delBk) {
      if (!confirm("Delete this booking record permanently? (Does NOT refund Razorpay)")) return;
      await deleteDoc(doc(db, "event_bookings", d.delBk));
      bookings = bookings.filter((x) => x.id !== d.delBk);
      toast("Booking deleted");
      return renderAdmin();
    }
    if (d.act === "export-csv") {
      const rows = [
        ["PassCode", "Name", "Phone", "Email", "Event", "Slot", "Tickets", "Coupon", "Subtotal", "Discount", "PlatformFee", "GST", "Total", "PaymentId", "Status", "CheckedIn"],
        ...bookings.map((b) => [
          b.passCode,
          b.customer?.name,
          b.customer?.phone,
          b.customer?.email,
          b.eventTitle,
          b.slotLabel || "",
          b.totalTickets,
          b.couponCode || "",
          b.breakdown?.subtotal ?? "",
          b.breakdown?.discount ?? "",
          b.breakdown?.platformFee ?? "",
          b.breakdown?.gst ?? "",
          b.breakdown?.total ?? "",
          b.razorpayPaymentId || "",
          b.status || "",
          b.checkedIn ? "Yes" : "No"
        ])
      ];
      const csv = rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
      a.download = `mercury-event-bookings-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      return;
    }
    if (d.act === "quick-scan") {
      stopScanner();
      tab = "scanner";
      scanResult = null;
      renderAdmin();
      window.scrollTo({ top: 0, behavior: "smooth" });
      setTimeout(() => startCameraScanner(), 120);
      return;
    }
    if (d.act === "start-cam") {
      startCameraScanner();
      return;
    }
    if (d.act === "stop-cam") {
      stopScanner();
    }
  } catch (err) {
    toast("Error: " + (err.message || err));
  }
});

document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const fd = new FormData(f);

  try {
    if (f.id === "login-form") {
      busy = true;
      loginErr = "";
      renderLogin();
      try {
        await signInWithEmailAndPassword(auth, fd.get("email").toString().trim(), fd.get("password").toString());
      } catch (err) {
        loginErr = err.message;
        busy = false;
        renderLogin();
      }
      return;
    }

    if (f.id === "event-form") {
      await handleSaveEvent(f);
      return;
    }

    if (f.id === "coupon-form") {
      await handleSaveCoupon(f);
      return;
    }

    if (f.id === "sponsor-form") {
      await handleSaveSponsor(f);
      return;
    }

    if (f.id === "ev-settings-form") {
      await handleSaveSettings(f);
      return;
    }

    if (f.id === "manual-scan-form") {
      await verifyAndCheckIn(fd.get("code").toString());
    }
  } catch (err) {
    if (f.id === "event-form") {
      eventFormErr = err.message || "Could not save event";
      renderAdmin();
    }
    toast("Save error: " + (err.message || err));
  }
});

document.addEventListener("input", (e) => {
  const t = e.target;
  if (t.id === "bk-search") {
    searchBooking = t.value;
    renderAdmin();
    const inp = $("#bk-search");
    if (inp) {
      inp.focus();
      inp.setSelectionRange(searchBooking.length, searchBooking.length);
    }
    return;
  }
  if (t.dataset?.imgUrl) {
    const previewWrap = t.closest(".img-field")?.querySelector(".img-preview");
    if (!previewWrap) return;
    const raw = t.value.trim();
    const valid = /^https?:\/\/.+/i.test(raw) || /^assets\/.+\.(png|jpg|jpeg|webp|gif|svg)$/i.test(raw);
    const url = valid ? resolveImg(raw, { thumb: true }) : "";
    const img = previewWrap.querySelector("img");
    if (url) {
      if (img) img.src = url;
      else {
        previewWrap.querySelector("span")?.remove();
        const newImg = document.createElement("img");
        newImg.src = url;
        newImg.alt = "Preview";
        previewWrap.prepend(newImg);
      }
    } else if (!raw) {
      img?.remove();
    }
  }
});

document.addEventListener("change", async (e) => {
  const t = e.target;
  if (t.id === "bk-event-filter") {
    filterEventId = t.value;
    return renderAdmin();
  }
  if (t.id === "scanner-event-filter") {
    scannerEventId = t.value;
    scanResult = null;
    return renderAdmin();
  }
  if (t.dataset.uploadFor) {
    const file = t.files?.[0];
    if (!file) return;
    const fieldName = t.dataset.uploadFor;
    const form = t.closest("form");
    const input = form?.querySelector(`input[name="${fieldName}"]`);
    const previewWrap = t.closest(".img-field")?.querySelector(".img-preview");

    toast("Optimizing & uploading to Cloudinary...");
    try {
      const url = await uploadToCloudinary(file, fieldName);
      if (input) input.value = url;
      const thumbUrl = resolveImg(url, { thumb: true });
      const img = previewWrap?.querySelector("img");
      if (img) img.src = thumbUrl;
      else if (previewWrap) {
        previewWrap.querySelector("span")?.remove();
        const newImg = document.createElement("img");
        newImg.src = thumbUrl;
        newImg.alt = "Preview";
        previewWrap.prepend(newImg);
      }
      toast("Uploaded! Click Save to apply.");
    } catch (err) {
      toast("Upload failed: " + err.message);
    }
  }
});

$("#ev-admin-root").innerHTML = `<div class="w" style="max-width:420px;margin:70px auto"><div class="card" style="text-align:center"><p style="color:#524b78">Loading Mercury Events Admin...</p></div></div>`;

onAuthStateChanged(auth, async (u) => {
  user = u;
  busy = false;
  if (u) {
    try {
      await loadAll();
    } catch (err) {
      toast("Load error: " + (err.message || err));
    }
  }
  renderAdmin();
});
