import { doc, getDoc } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import { db } from "./events-config.js?v=4";
import { DEFAULT_EVENT_SETTINGS, esc, resolveImg } from "./events-defaults.js?v=4";

const $ = (s) => document.querySelector(s);

function toast(msg) {
  const el = $("#toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("show"), 3000);
}

function makeQrDataUrl(text) {
  const qr = window.qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createDataURL(6, 2);
}

async function downloadPassPng(booking, settings, qrDataUrl) {
  const canvas = document.createElement("canvas");
  canvas.width = 720;
  canvas.height = 980;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = settings.color || "#5b10d6";
  ctx.fillRect(0, 0, canvas.width, 190);

  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 28px sans-serif";
  ctx.fillText(settings.brandName || "Mercury Events", 40, 68);
  ctx.font = "bold 36px sans-serif";
  ctx.fillText(booking.eventTitle || "Event Pass", 40, 126);
  ctx.font = "20px sans-serif";
  ctx.fillText(`${booking.eventDate || ""} · ${booking.eventTime || ""}`, 40, 162);

  ctx.fillStyle = "#10093f";
  ctx.font = "bold 26px sans-serif";
  ctx.fillText(`Attendee: ${booking.customer?.name || ""}`, 40, 250);
  ctx.font = "22px sans-serif";
  ctx.fillStyle = "#4b4470";
  ctx.fillText(`Phone: ${booking.customer?.phone || ""}`, 40, 290);
  ctx.fillText(`Email: ${booking.customer?.email || ""}`, 40, 325);
  ctx.fillText(`Venue: ${booking.eventVenue || ""}`, 40, 360);

  const itemsText = (booking.items || []).map((i) => `${i.name} x${i.qty}`).join(", ");
  ctx.fillStyle = "#10093f";
  ctx.font = "bold 22px sans-serif";
  ctx.fillText(`Passes: ${itemsText} (${booking.totalTickets} total)`, 40, 412);
  ctx.fillText(`Pass Code: ${booking.passCode}`, 40, 450);

  const qrImg = new Image();
  qrImg.src = qrDataUrl;
  await new Promise((r) => (qrImg.onload = r));
  ctx.drawImage(qrImg, 210, 500, 300, 300);

  ctx.fillStyle = "#5b5480";
  ctx.font = "18px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("Scan this QR code at the entry gate", 360, 845);
  ctx.fillText(`Paid ₹${Number(booking.breakdown?.total || 0).toFixed(2)} · ID: ${booking.id}`, 360, 880);

  const a = document.createElement("a");
  a.href = canvas.toDataURL("image/png");
  a.download = `mercury-pass-${booking.passCode || booking.id}.png`;
  a.click();
}

(async () => {
  const params = new URLSearchParams(location.search);
  const bookingId = params.get("id");
  const root = $("#pass-root");

  if (!bookingId) {
    root.innerHTML = `<div class="pass-wrap"><div class="card"><h2>Pass Not Found</h2><p style="margin:10px 0">Missing Booking ID.</p><a class="btn" href="/">← Back to Events</a></div></div>`;
    return;
  }

  let settings = { ...DEFAULT_EVENT_SETTINGS };
  try {
    const [setSnap, bSnap] = await Promise.all([
      getDoc(doc(db, "event_settings", "config")),
      getDoc(doc(db, "event_bookings", bookingId))
    ]);
    if (setSnap.exists()) settings = { ...settings, ...setSnap.data() };
    document.documentElement.style.setProperty("--p", settings.color || "#5b10d6");

    if (!bSnap.exists()) {
      root.innerHTML = `<div class="pass-wrap"><div class="card"><h2>Pass Not Found</h2><p style="margin:10px 0">No booking found for ID: ${esc(bookingId)}</p><a class="btn" href="/">← Back to Events</a></div></div>`;
      return;
    }

    const booking = { id: bSnap.id, ...bSnap.data() };
    const passUrl = `${location.origin}/pass?id=${encodeURIComponent(booking.id)}`;
    const qrPayload = JSON.stringify({ id: booking.id, code: booking.passCode, url: passUrl });
    const qrDataUrl = makeQrDataUrl(qrPayload);

    root.innerHTML = `
      <div class="pass-wrap">
        <div class="pass-card">
          <div class="pass-top">
            <div>
              <small style="opacity:.88">${esc(settings.brandName)}</small>
              <h1 style="font-size:1.35rem">${esc(booking.eventTitle)}</h1>
              <small>${esc(booking.eventDate)} · ${esc(booking.eventTime)}</small>
            </div>
            ${
              settings.logo
                ? `<img src="${esc(resolveImg(settings.logo, { thumb: true }))}" alt="" style="height:44px;background:#fff;padding:4px;border-radius:10px">`
                : ""
            }
          </div>
          <div class="pass-body">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
              <b>${esc(booking.passCode)}</b>
              <span class="badge ${booking.checkedIn ? "warn" : "ok"}">${
      booking.checkedIn ? "Already Checked-In" : "Valid Entry Pass"
    }</span>
            </div>
            <p><b>Attendee:</b> ${esc(booking.customer?.name)}</p>
            <p><b>Phone:</b> ${esc(booking.customer?.phone)}</p>
            <p><b>Email:</b> ${esc(booking.customer?.email)}</p>
            <p><b>Venue:</b> ${esc(booking.eventVenue)}</p>
            ${booking.slotLabel ? `<p><b>Slot / Day:</b> ${esc(booking.slotLabel)}</p>` : ""}
            <p><b>Passes:</b> ${(booking.items || []).map((i) => `${esc(i.name)} ×${i.qty}`).join(", ")}</p>
            <p><b>Paid:</b> ₹${Number(booking.breakdown?.total || 0).toFixed(2)} ${
      booking.couponCode ? `(Coupon: ${esc(booking.couponCode)})` : ""
    }</p>

            <div class="pass-qr">
              <img src="${qrDataUrl}" alt="QR Pass" style="width:200px;height:200px" />
              <small style="color:#524b78">Present this QR code at the event gate</small>
            </div>

            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button class="btn" id="dl-pass" style="flex:1">Download Pass (PNG)</button>
              <button class="btn alt" id="copy-link">Copy URL</button>
              <a class="btn alt" href="/">All Events</a>
            </div>
          </div>
        </div>
      </div>
    `;

    $("#dl-pass").onclick = () => downloadPassPng(booking, settings, qrDataUrl);
    $("#copy-link").onclick = async () => {
      await navigator.clipboard.writeText(passUrl);
      toast("Pass URL copied!");
    };
  } catch (err) {
    root.innerHTML = `<div class="pass-wrap"><div class="card"><h2>Error loading pass</h2><p>${esc(
      err.message
    )}</p></div></div>`;
  }
})();
