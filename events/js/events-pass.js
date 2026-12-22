import { doc, getDoc } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import { db } from "./events-config.js?v=16";
import { DEFAULT_EVENT_SETTINGS, esc, resolveImg } from "./events-defaults.js?v=16";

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
  if (!window.qrcode) return "";
  const qr = window.qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createDataURL(6, 2);
}

async function downloadPassPng(booking, settings, qrDataUrl) {
  const canvas = document.createElement("canvas");
  canvas.width = 720;
  canvas.height = 1020;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = settings.color || "#5b10d6";
  ctx.fillRect(0, 0, canvas.width, 190);

  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 28px sans-serif";
  ctx.fillText(settings.brandName || "Mercury Events", 40, 68);
  ctx.font = "bold 36px sans-serif";
  ctx.fillText(String(booking.eventTitle || "Event Pass").slice(0, 32), 40, 126);
  ctx.font = "20px sans-serif";
  ctx.fillText(`${booking.eventDate || ""} · ${booking.eventTime || ""}`, 40, 162);

  ctx.fillStyle = "#10093f";
  ctx.font = "bold 26px sans-serif";
  ctx.fillText(`Attendee: ${booking.customer?.name || ""}`, 40, 248);
  ctx.font = "22px sans-serif";
  ctx.fillStyle = "#4b4470";
  ctx.fillText(`Phone: ${booking.customer?.phone || ""}`, 40, 286);
  ctx.fillText(`Email: ${booking.customer?.email || ""}`, 40, 322);
  ctx.fillText(`Venue: ${booking.eventVenue || ""}`, 40, 358);
  let y = 394;
  if (booking.slotLabel) {
    ctx.fillText(`Slot: ${booking.slotLabel}`, 40, y);
    y += 36;
  }

  const itemsText = (booking.items || []).map((i) => `${i.name} x${i.qty}`).join(", ");
  ctx.fillStyle = "#10093f";
  ctx.font = "bold 22px sans-serif";
  ctx.fillText(`Passes: ${itemsText} (${booking.totalTickets} total)`, 40, y + 12);
  ctx.fillText(`Pass Code: ${booking.passCode}`, 40, y + 50);

  if (qrDataUrl) {
    const qrImg = new Image();
    qrImg.src = qrDataUrl;
    await new Promise((resolve) => {
      qrImg.onload = resolve;
      qrImg.onerror = resolve;
    });
    ctx.drawImage(qrImg, 210, y + 90, 300, 300);
  }

  ctx.fillStyle = "#5b5480";
  ctx.font = "18px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("Scan this QR code at the entry gate", 360, y + 435);
  ctx.fillText(`Paid ₹${Number(booking.breakdown?.total || 0).toFixed(2)} · Ref: ${booking.razorpayPaymentId || booking.id}`, 360, y + 470);

  const a = document.createElement("a");
  a.href = canvas.toDataURL("image/png");
  a.download = `mercury-pass-${booking.passCode || booking.id}.png`;
  a.click();
}

(async () => {
  const params = new URLSearchParams(location.search);
  const bookingId = (params.get("id") || "").trim();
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
    if (document.body.classList.contains("ev-party") && !document.querySelector(".party-bg")) {
      const colors = ["#fbbf24", "#ec4899", "#a855f7", "#22d3ee"];
      const confetti = Array.from({ length: 14 }, (_, i) => {
        const left = (i * 7.1 + 2) % 96;
        const dur = 9 + (i % 5) * 1.8;
        const delay = -((i * 1.4) % 9);
        return `<span class="confetti-piece${i % 2 ? " round" : ""}" style="left:${left.toFixed(1)}%;background:${colors[i % colors.length]};animation-duration:${dur.toFixed(1)}s;animation-delay:${delay.toFixed(1)}s"></span>`;
      }).join("");
      document.body.insertAdjacentHTML(
        "afterbegin",
        `<div class="party-bg" aria-hidden="true"><div class="party-beam b1"></div><div class="party-beam b2"></div><div class="party-orb o1"></div><div class="party-orb o2"></div>${confetti}</div>`
      );
    }

    if (!bSnap.exists()) {
      root.innerHTML = `<div class="pass-wrap"><div class="card"><h2>Pass Not Found</h2><p style="margin:10px 0">No booking found for ID: ${esc(bookingId)}</p><a class="btn" href="/">← Back to Events</a></div></div>`;
      return;
    }

    const booking = { id: bSnap.id, ...bSnap.data() };
    try {
      localStorage.setItem(
        "mmm_recent_pass_v1",
        JSON.stringify({
          bookingId: booking.id,
          passCode: booking.passCode || "",
          eventTitle: booking.eventTitle || ""
        })
      );
    } catch {}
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
            <div class="pass-code-banner">
              <div>
                <small style="display:block;color:#524b78;font-weight:700;text-transform:uppercase;font-size:.7rem;letter-spacing:.06em">Pass Code</small>
                <span class="pass-code-val">${esc(booking.passCode || "—")}</span>
              </div>
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                <button class="btn alt sm" type="button" id="copy-code">Copy Code</button>
                <span class="badge ${booking.checkedIn ? "warn" : "ok"}">${
      booking.checkedIn ? "Already Checked-In" : "Valid Entry Pass"
    }</span>
              </div>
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
            ${
              booking.razorpayPaymentId
                ? `<p style="font-size:.82rem;color:#524b78"><b>Payment ID:</b> ${esc(booking.razorpayPaymentId)}</p>`
                : ""
            }

            <div class="pass-qr">
              ${
                qrDataUrl
                  ? `<img src="${qrDataUrl}" alt="QR Pass" style="width:200px;height:200px" />`
                  : `<p style="color:#dc2626;font-size:.85rem">QR library failed to load. Show Pass Code <b>${esc(booking.passCode)}</b> at gate.</p>`
              }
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
    $("#copy-code").onclick = async () => {
      try {
        await navigator.clipboard.writeText(booking.passCode || "");
        toast(`Pass Code copied: ${booking.passCode}`);
      } catch {
        toast("Copy failed — note down: " + booking.passCode);
      }
    };
    $("#copy-link").onclick = async () => {
      try {
        await navigator.clipboard.writeText(passUrl);
        toast("Pass URL copied!");
      } catch {
        toast("Copy failed — copy the address bar URL manually.");
      }
    };
  } catch (err) {
    root.innerHTML = `<div class="pass-wrap"><div class="card"><h2>Error loading pass</h2><p>${esc(
      err.message
    )}</p></div></div>`;
  }
})();
