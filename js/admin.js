import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  doc,
  getDoc,
  setDoc,
  collection,
  getDocs,
  updateDoc,
  deleteDoc,
  orderBy,
  query
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import { auth, db, CLOUDINARY_DEFAULT } from "./firebase-config.js?v=7";
import { DEF, SCHEMA, ICONS, esc, resolveImg } from "./defaults.js?v=7";

const CACHE_KEY = "mmm_site_cache_v1";

const TAB_LABELS = {
  dashboard: "Dashboard",
  settings: "Settings & SEO",
  sections: "Show / Hide",
  services: "Services",
  process: "Growth Process",
  projects: "Client Projects",
  testimonials: "Client Stories",
  insights: "Insights",
  faqs: "FAQs",
  brands: "Client Logos",
  points: "Approach Points",
  leads: "Leads & Emails",
  backup: "Backup"
};

const SINGULAR_LABELS = {
  services: "Service",
  process: "Process Step",
  projects: "Client Project",
  testimonials: "Client Story",
  insights: "Insight Article",
  faqs: "FAQ",
  brands: "Client Logo",
  points: "Approach Point"
};

const TAB_HINTS = {
  brands: "Add client brand logos shown in the animated horizontal marquee strip on the homepage.",
  projects: "Add client work with a project cover image, optional client logo badge, and external link.",
  services: "Choose a vector icon OR upload/paste a custom real image icon for each service.",
  process: "Manage the 4-step Growth Blueprint shown alongside the 2D illustration.",
  faqs: "Manage Frequently Asked Questions shown alongside the FAQ 2D illustration."
};

const $ = (s) => document.querySelector(s);
const CONTENT_REF = doc(db, "site", "content");
const CLD_PRIVATE_REF = doc(db, "admin_config", "cloudinary");

let D = structuredClone(DEF);
let leads = [];
let user = null;
let tab = "dashboard";
let editIdx = -1;
let pendingDel = "";
let loginErr = "";
let loginEmail = "";
let busy = false;
let privateCld = {
  apiKey: CLOUDINARY_DEFAULT.apiKey || "",
  apiSecret: ""
};
const deleteTokens = new Map();
const sessionUploads = new Set();

function toast(msg) {
  const el = $("#toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("show"), 3200);
}

function mergeData(remote) {
  if (!remote) return structuredClone(DEF);
  return {
    ...structuredClone(DEF),
    ...remote,
    settings: { ...DEF.settings, ...(remote.settings || {}) },
    show: { ...DEF.show, ...(remote.show || {}) }
  };
}

async function loadContent() {
  const snap = await getDoc(CONTENT_REF);
  if (snap.exists()) {
    D = mergeData(snap.data());
  } else {
    D = structuredClone(DEF);
  }
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(D));
  } catch {}
}

async function loadLeads() {
  try {
    const q = query(collection(db, "leads"), orderBy("createdAt", "desc"));
    const snap = await getDocs(q);
    leads = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch {
    const snap = await getDocs(collection(db, "leads"));
    leads = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }
}

async function loadPrivateCld() {
  try {
    const snap = await getDoc(CLD_PRIVATE_REF);
    if (snap.exists()) {
      const data = snap.data();
      privateCld = {
        apiKey: (data.apiKey || CLOUDINARY_DEFAULT.apiKey || "").trim(),
        apiSecret: (data.apiSecret || "").trim()
      };
    }
  } catch {
    privateCld = { apiKey: CLOUDINARY_DEFAULT.apiKey || "", apiSecret: "" };
  }
}

async function saveContent(message = "Saved to Firestore") {
  D.updated = Date.now();
  await setDoc(CONTENT_REF, D);
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(D));
  } catch {}
  toast(message);
}

function collectImageUrls(data = D) {
  const urls = new Set();
  if (!data) return urls;
  for (const k of ["logo", "favicon", "ogImage", "heroImage", "approachImage", "processImage", "faqImage"]) {
    if (data.settings?.[k]) urls.add(data.settings[k]);
  }
  for (const k of Object.keys(SCHEMA)) {
    for (const item of data[k] || []) {
      if (item?.image) urls.add(item.image);
      if (item?.clientLogo) urls.add(item.clientLogo);
    }
  }
  return urls;
}

function extractCloudinaryInfo(url) {
  if (!url || typeof url !== "string") return null;
  const clean = url.split(/[?#]/)[0];
  const m = clean.match(/^https?:\/\/res\.cloudinary\.com\/([^/]+)\/image\/upload\/(.+)$/i);
  if (!m) return null;
  const cloudName = m[1];
  const parts = m[2].split("/").filter(Boolean);
  const vIdx = parts.findIndex((p) => /^v\d+$/.test(p));
  const idParts =
    vIdx >= 0
      ? parts.slice(vIdx + 1)
      : parts.filter((p) => !p.includes(",") && !/^(f_auto|q_auto|c_|w_|h_|dpr_)/.test(p));
  if (!idParts.length) return null;
  const publicId = idParts.join("/").replace(/\.[^/.]+$/, "");
  return publicId ? { cloudName, publicId } : null;
}

async function sha1Hex(str) {
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function deleteCloudinaryAsset(url) {
  const info = extractCloudinaryInfo(url);
  if (!info) return { ok: true, skipped: true };

  const apiKey = (privateCld.apiKey || CLOUDINARY_DEFAULT.apiKey || "").trim();
  const apiSecret = (privateCld.apiSecret || "").trim();

  if (apiKey && apiSecret) {
    const timestamp = Math.floor(Date.now() / 1000);
    const sigBase = `public_id=${info.publicId}&timestamp=${timestamp}${apiSecret}`;
    const signature = await sha1Hex(sigBase);
    const fd = new FormData();
    fd.append("public_id", info.publicId);
    fd.append("api_key", apiKey);
    fd.append("timestamp", String(timestamp));
    fd.append("signature", signature);
    const res = await fetch(`https://api.cloudinary.com/v1_1/${info.cloudName}/image/destroy`, {
      method: "POST",
      body: fd
    });
    const data = await res.json().catch(() => ({}));
    return {
      ok: res.ok && (data.result === "ok" || data.result === "not found"),
      data
    };
  }

  const token = deleteTokens.get(url);
  if (token) {
    const fd = new FormData();
    fd.append("token", token);
    const res = await fetch(`https://api.cloudinary.com/v1_1/${info.cloudName}/delete_by_token`, {
      method: "POST",
      body: fd
    });
    deleteTokens.delete(url);
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && data.result === "ok", data };
  }

  return { ok: false, reason: "no-secret" };
}

async function cleanupRemovedUrls(oldUrls) {
  const stillUsed = collectImageUrls(D);
  const candidates = [...new Set(oldUrls)].filter(
    (u) => u && !stillUsed.has(u) && extractCloudinaryInfo(u)
  );
  if (!candidates.length) return { deleted: 0, needsSecret: false };

  let deleted = 0;
  let needsSecret = false;
  for (const url of candidates) {
    try {
      const r = await deleteCloudinaryAsset(url);
      if (r.ok && !r.skipped) {
        deleted++;
        sessionUploads.delete(url);
      } else if (r.reason === "no-secret") {
        needsSecret = true;
      }
    } catch (err) {
      console.warn("Cloudinary delete failed:", err);
    }
  }
  return { deleted, needsSecret };
}

async function optimizeImageForUpload(file, fieldName) {
  if (!file.type.startsWith("image/") || /svg|gif/i.test(file.type)) {
    return { file, name: file.name };
  }
  const maxDim = /logo|favicon/i.test(fieldName) ? 512 : 1600;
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

    const blob = await new Promise((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/webp", 0.84)
    );
    if (blob && blob.size < file.size) {
      const base = file.name.replace(/\.[^/.]+$/, "");
      return { file: blob, name: `${base}.webp` };
    }
  } catch (err) {
    console.warn("Client image optimization skipped:", err);
  }
  return { file, name: file.name };
}

async function uploadToCloudinary(file, fieldName) {
  const cloudName =
    (D.settings.cloudinaryCloudName || "").trim() || CLOUDINARY_DEFAULT.cloudName;
  const uploadPreset =
    (D.settings.cloudinaryUploadPreset || "").trim() || CLOUDINARY_DEFAULT.uploadPreset;

  if (!cloudName || !uploadPreset) {
    throw new Error(
      "Cloudinary not configured. Add Cloud Name & Unsigned Upload Preset in Settings -> Cloudinary."
    );
  }

  const optimized = await optimizeImageForUpload(file, fieldName);
  const fd = new FormData();
  fd.append("file", optimized.file, optimized.name);
  fd.append("upload_preset", uploadPreset);
  fd.append("folder", "mercury-website");

  const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
    method: "POST",
    body: fd
  });
  const data = await res.json();
  if (!res.ok || !data.secure_url) {
    throw new Error(data.error?.message || "Cloudinary upload failed");
  }
  if (data.delete_token) deleteTokens.set(data.secure_url, data.delete_token);
  sessionUploads.add(data.secure_url);
  return { url: data.secure_url, bytes: data.bytes || optimized.file.size };
}

function field(k, v, full = false) {
  const labelText = k.replace(/([A-Z])/g, " $1");
  const val = v ?? "";
  const cls = full ? 'class="full"' : "";

  if (/text|quote|article|description|subtext|answer/i.test(k)) {
    return `<label ${cls}>${esc(labelText)}<textarea name="${esc(
      k
    )}" rows="3">${esc(val)}</textarea></label>`;
  }

  if (/image|logo|favicon/i.test(k)) {
    const preview = val ? resolveImg(val, { thumb: true }) : "";
    return `<div ${cls}>
      <label>${esc(labelText)}</label>
      <div class="img-field">
        <div class="img-preview">
          ${preview ? `<img src="${esc(preview)}" alt="Preview">` : '<span class="muted">No image</span>'}
          <div style="flex:1;min-width:210px">
            <span class="muted" style="display:block;font-size:.75rem;margin-bottom:2px">Option 1: Paste Image URL (or @key like @hero)</span>
            <input type="text" data-img-url="${esc(k)}" name="${esc(k)}" value="${esc(
      val
    )}" placeholder="https://... or @hero" style="margin:0" />
          </div>
        </div>
        <div class="upload-row">
          <span class="muted" style="font-size:.75rem">Option 2: Upload file</span>
          <input type="file" accept="image/*" data-upload-for="${esc(k)}" />
          <button type="button" class="btn sm danger" data-clear-img="${esc(k)}">Remove</button>
        </div>
      </div>
    </div>`;
  }

  if (k === "icon") {
    return `<label ${cls}>${esc(labelText)}
      <select name="icon">
        ${Object.keys(ICONS)
          .map((i) => `<option value="${esc(i)}" ${i === val ? "selected" : ""}>${esc(i)}</option>`)
          .join("")}
      </select>
    </label>`;
  }

  if (k === "color") {
    return `<label ${cls}>${esc(labelText)}<input type="color" name="color" value="${esc(
      val || "#5b10d6"
    )}"></label>`;
  }

  return `<label ${cls}>${esc(labelText)}<input type="text" name="${esc(k)}" value="${esc(
    val
  )}"></label>`;
}

function renderLogin() {
  $("#admin-root").innerHTML = `
    <div class="admin-wrap">
      <form id="login-form" class="card login-box">
        <div class="brand-mini" style="margin-bottom:14px">
          <img src="${esc(resolveImg(D.settings.logo))}" alt="Logo" />
          <span>Mercury Admin</span>
        </div>
        <h2>Sign in</h2>
        <p class="sub">Use your Firebase Admin email and password to manage website content.</p>
        ${loginErr ? `<div class="msg-err">${esc(loginErr)}</div>` : ""}
        <label>Email<input type="email" name="email" required value="${esc(
          loginEmail
        )}" placeholder="admin@example.com" /></label>
        <label style="margin-top:10px">Password<input type="password" name="password" required placeholder="••••••••" /></label>
        <div style="display:flex;gap:10px;align-items:center;margin-top:14px;flex-wrap:wrap">
          <button class="btn" type="submit" ${busy ? "disabled" : ""}>${
    busy ? "Signing in..." : "Sign in"
  }</button>
          <button class="btn alt sm" type="button" data-act="reset-pw">Forgot password?</button>
          <a class="muted" href="/" style="margin-left:auto">← Back to site</a>
        </div>
      </form>
    </div>
  `;
}

function renderDashboard() {
  const newLeads = leads.filter((l) => (l.status || "new") === "new").length;
  const counts = [
    ["services", D.services.length],
    ["process", D.process.length],
    ["projects", D.projects.length],
    ["brands", D.brands.length],
    ["testimonials", D.testimonials.length],
    ["insights", D.insights.length],
    ["faqs", D.faqs.length],
    ["leads", leads.length]
  ];

  return `
    <div class="stats-grid">
      ${counts
        .map(
          ([k, n]) => `<div class="stat-card" data-tab="${k}">
            <b>${n}</b>
            <span>${esc(TAB_LABELS[k] || k)}</span>
          </div>`
        )
        .join("")}
    </div>
    <div class="card">
      <h2>Quick Actions</h2>
      <p class="muted" style="margin-bottom:14px">
        Changes saved here sync live to the website via Firebase Firestore. Uploaded images go to Cloudinary CDN (0 Firebase Hosting bandwidth).
        ${newLeads > 0 ? `<br><b>${newLeads} new enquiry lead(s)</b> waiting in Leads & Emails.` : ""}
      </p>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn" data-tab="settings">Settings, Map, Favicon & Socials</button>
        <button class="btn alt" data-tab="brands">Manage Client Logos</button>
        <button class="btn alt" data-tab="projects">Manage Client Projects</button>
        <button class="btn alt" data-tab="sections">Show / Hide Sections</button>
        <button class="btn alt" data-tab="leads">View Leads (${leads.length})</button>
      </div>
    </div>
  `;
}

function renderSeoPreviewHtml(s) {
  const title = (s.seoTitle || "").trim() || `${s.name} ${s.nameLine2} — Digital Marketing & Growth Agency`;
  const desc = (s.seoDescription || "").trim() || s.subtext || "";
  const ogSrc = resolveImg(s.ogImage || s.heroImage);
  return `
    <h3>Live Google Search & Social Share Preview</h3>
    <div class="seo-preview-grid">
      <div class="seo-google-box">
        <div class="seo-google-url">${esc(location.origin)}</div>
        <div class="seo-google-title" id="prev-seo-title">${esc(title)}</div>
        <div class="seo-google-desc" id="prev-seo-desc">${esc(desc)}</div>
      </div>
      <div class="seo-og-box">
        <img id="prev-og-img" src="${esc(ogSrc)}" alt="OG Preview" />
        <div style="font-weight:700;font-size:.86rem" id="prev-og-title">${esc(title)}</div>
        <div class="muted" style="font-size:.78rem" id="prev-og-desc">${esc(desc)}</div>
      </div>
    </div>
  `;
}

function renderSettings() {
  const s = D.settings;
  const groups = [
    ["Brand, Theme, Favicon & SEO / OG", ["name", "nameLine2", "logo", "favicon", "color", "seoTitle", "seoDescription", "ogImage"]],
    ["Hero Section", ["badge", "headline", "highlight", "subtext", "heroImage"]],
    [
      "Impact Metrics Strip",
      ["stat1Value", "stat1Label", "stat2Value", "stat2Label", "stat3Value", "stat3Label", "stat4Value", "stat4Label"]
    ],
    [
      "Section Headings & Copy",
      [
        "brandsTitle",
        "servicesTag",
        "servicesTitle",
        "servicesHighlight",
        "servicesTitleEnd",
        "servicesSubtext",
        "processTag",
        "processTitle",
        "processSubtext",
        "processImage",
        "approachTag",
        "approachTitle",
        "approachText",
        "approachImage",
        "projectsTag",
        "projectsTitle",
        "projectsSubtext",
        "testimonialsTag",
        "testimonialsTitle",
        "testimonialsSubtext",
        "insightsTag",
        "insightsTitle",
        "insightsSubtext",
        "faqTag",
        "faqTitle",
        "faqSubtext",
        "faqImage",
        "auditTag",
        "auditTitle",
        "auditText",
        "auditBtn",
        "contactTitle",
        "contactSubtext"
      ]
    ],
    [
      "Contact, Google Map & Social Links",
      [
        "location",
        "mapEmbedUrl",
        "mapLink",
        "phone",
        "whatsapp",
        "email",
        "googleReviews",
        "instagram",
        "facebook",
        "youtube",
        "linkedin",
        "twitter"
      ]
    ],
    ["Cloudinary Image Upload Config", ["cloudinaryCloudName", "cloudinaryUploadPreset"]]
  ];

  return `<form id="settings-form" class="card">
    <h2>Website Settings</h2>
    ${groups
      .map(
        ([title, keys], idx) => `
        <h3>${esc(title)}</h3>
        <div class="form-grid">
          ${keys
            .map((k) =>
              field(
                k,
                s[k],
                /subtext|seoTitle|seoDescription|approachText|auditText|headline|logo|favicon|ogImage|heroImage|approachImage|processImage|faqImage|mapEmbedUrl/i.test(
                  k
                )
              )
            )
            .join("")}
        </div>
        ${idx === 0 ? renderSeoPreviewHtml(s) : ""}
      `
      )
      .join("")}
    <div style="margin-top:18px">
      <button class="btn" type="submit">Save All Settings</button>
    </div>
  </form>

  <form id="cloudinary-secret-form" class="card">
    <h2>Cloudinary Delete Credentials (Admin-Only)</h2>
    <p class="muted" style="margin-bottom:12px">
      Stored securely in Firebase <b>admin_config/cloudinary</b> (readable only when signed in as Admin). Required to auto-delete replaced or removed images from Cloudinary.
    </p>
    <div class="form-grid">
      <label>API Key<input type="text" name="apiKey" value="${esc(
        privateCld.apiKey || CLOUDINARY_DEFAULT.apiKey || ""
      )}" placeholder="672165278574842" /></label>
      <label>API Secret<input type="password" name="apiSecret" value="" placeholder="${
        privateCld.apiSecret ? "Saved securely (enter new secret to update)" : "Paste Cloudinary API Secret"
      }" autocomplete="new-password" /></label>
    </div>
    <div style="margin-top:14px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <button class="btn" type="submit">Save Delete Credentials</button>
      <span class="badge-pill ${privateCld.apiSecret ? "ok" : "warn"}">${
    privateCld.apiSecret ? "Auto-delete active" : "Secret not saved yet"
  }</span>
    </div>
  </form>`;
}

function renderSections() {
  return `<div class="card">
    <h2>Section Visibility</h2>
    <p class="muted" style="margin-bottom:12px">Toggle any section on or off on the live website.</p>
    ${Object.keys(D.show)
      .map(
        (k) => `<div class="row">
          <b style="text-transform:capitalize">${esc(k)}</b>
          <button class="btn sm ${D.show[k] ? "" : "alt"}" data-toggle="${esc(k)}">
            ${D.show[k] ? "Visible" : "Hidden"}
          </button>
        </div>`
      )
      .join("")}
  </div>`;
}

function renderCrudTab() {
  const items = D[tab] || [];
  const item = editIdx >= 0 ? items[editIdx] || {} : {};
  const keys = SCHEMA[tab];
  const singular = SINGULAR_LABELS[tab] || tab.slice(0, -1);
  const tabTitle = TAB_LABELS[tab] || tab;

  return `
    <form id="item-form" class="card">
      <h2>${editIdx < 0 ? `Add new ${esc(singular)}` : `Edit ${esc(singular)}`}</h2>
      ${TAB_HINTS[tab] ? `<p class="muted" style="margin-bottom:12px">${esc(TAB_HINTS[tab])}</p>` : ""}
      <div class="form-grid">
        ${keys
          .map((k) => field(k, item[k], /description|article|quote|answer|question|image|clientLogo/i.test(k)))
          .join("")}
      </div>
      <div style="margin-top:14px;display:flex;gap:8px">
        <button class="btn" type="submit">${editIdx < 0 ? `Add ${esc(singular)}` : "Save Changes"}</button>
        ${
          editIdx >= 0
            ? '<button class="btn alt" type="button" data-act="cancel-edit">Cancel</button>'
            : ""
        }
      </div>
    </form>

    <div class="card">
      <h2>All ${esc(tabTitle)} (${items.length})</h2>
      ${
        items.length === 0
          ? '<p class="muted">No items yet. Add one above.</p>'
          : items
              .map((x, i) => {
                const thumb = x.image ? resolveImg(x.image, { thumb: true }) : "";
                const label = x.title || x.name || x.question || x.quote?.slice(0, 40) || `Item #${i + 1}`;
                const delKey = `${tab}:${i}`;
                return `<div class="row">
                  <div class="item-meta">
                    ${thumb ? `<img class="item-thumb" src="${esc(thumb)}" alt="">` : ""}
                    <div>
                      <b>${esc(label)}</b>
                      ${x.category ? `<div class="muted">${esc(x.category)}</div>` : ""}
                      ${x.business ? `<div class="muted">${esc(x.business)}</div>` : ""}
                    </div>
                  </div>
                  <div class="item-actions">
                    <button class="btn sm alt" data-up="${i}" ${i === 0 ? "disabled" : ""}>↑ Up</button>
                    <button class="btn sm alt" data-down="${i}" ${
                  i === items.length - 1 ? "disabled" : ""
                }>↓ Down</button>
                    <button class="btn sm" data-edit="${i}">Edit</button>
                    <button class="btn sm danger" data-del="${i}">
                      ${pendingDel === delKey ? "Confirm Delete" : "Delete"}
                    </button>
                  </div>
                </div>`;
              })
              .join("")
      }
    </div>
  `;
}

function renderLeads() {
  return `<div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h2>Website Enquiries / Leads (${leads.length})</h2>
      <button class="btn sm alt" data-act="refresh-leads">Refresh</button>
    </div>
    ${
      leads.length === 0
        ? '<p class="muted">No enquiries received yet.</p>'
        : leads
            .map((l) => {
              const dt = l.createdAt?.toDate ? l.createdAt.toDate().toLocaleString() : "Just now";
              const st = l.status || "new";
              const badgeCls = st === "closed" ? "ok" : st === "contacted" ? "warn" : "";
              const waNum = (l.phone || "").replace(/\D/g, "");
              return `<div class="row">
                <div>
                  <b>${esc(l.name)}</b> · <a href="tel:${esc(l.phone)}">${esc(l.phone)}</a>
                  ${l.email ? ` · <a href="mailto:${esc(l.email)}">${esc(l.email)}</a>` : ""}
                  <span class="badge-pill ${badgeCls}">${esc(st)}</span>
                  <div class="muted">${esc(l.service)} · ${esc(dt)}</div>
                  ${l.message ? `<p style="margin-top:4px">${esc(l.message)}</p>` : ""}
                </div>
                <div class="item-actions">
                  ${
                    l.email
                      ? `<a class="btn sm alt" href="mailto:${esc(l.email)}?subject=${encodeURIComponent(
                          "Re: Your enquiry with " + D.settings.name
                        )}">Email</a>`
                      : ""
                  }
                  ${
                    waNum
                      ? `<a class="btn sm alt" href="https://wa.me/${esc(
                          waNum
                        )}" target="_blank" rel="noopener">WhatsApp</a>`
                      : ""
                  }
                  <select data-lead-status="${esc(l.id)}" style="width:auto;margin:0;padding:5px 8px">
                    ${["new", "contacted", "closed"]
                      .map((s) => `<option value="${s}" ${s === st ? "selected" : ""}>${s}</option>`)
                      .join("")}
                  </select>
                  <button class="btn sm danger" data-del-lead="${esc(l.id)}">Delete</button>
                </div>
              </div>`;
            })
            .join("")
    }
  </div>`;
}

function renderBackup() {
  return `<div class="card">
    <h2>Backup, Restore & Sync</h2>
    <p class="muted" style="margin-bottom:14px">
      Export your entire website configuration as JSON, restore from a previous backup, or reset to the default template.
    </p>
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:18px">
      <button class="btn" data-act="backup-json">Download JSON Backup</button>
      <button class="btn alt" data-act="seed-defaults">Save Current State to Firestore</button>
      <button class="btn danger" data-act="reset-defaults">Reset to Default Template</button>
    </div>
    <label>Restore from JSON Backup
      <input type="file" id="restore-json" accept=".json" />
    </label>
  </div>`;
}

function renderAdmin() {
  document.documentElement.style.setProperty("--p", D.settings.color || "#5b10d6");
  if (!user) {
    renderLogin();
    return;
  }

  const tabs = [
    "dashboard",
    "settings",
    "sections",
    ...Object.keys(SCHEMA),
    "leads",
    "backup"
  ];

  let body = "";
  if (tab === "dashboard") body = renderDashboard();
  else if (tab === "settings") body = renderSettings();
  else if (tab === "sections") body = renderSections();
  else if (tab === "leads") body = renderLeads();
  else if (tab === "backup") body = renderBackup();
  else body = renderCrudTab();

  $("#admin-root").innerHTML = `
    <div class="topbar">
      <div class="topbar-inner">
        <div class="brand-mini">
          <img src="${esc(resolveImg(D.settings.logo))}" alt="Logo" />
          <span>${esc(D.settings.name)} Admin</span>
        </div>
        <div class="top-actions">
          <span class="muted">${esc(user.email)}</span>
          <a class="btn sm alt" href="/" target="_blank">View Live Site ↗</a>
          <button class="btn sm danger" data-act="logout">Sign out</button>
        </div>
      </div>
    </div>

    <div class="admin-wrap">
      <div class="tabs">
        ${tabs
          .map((t) => {
            const newCnt =
              t === "leads" ? leads.filter((l) => (l.status || "new") === "new").length : 0;
            const lbl = `${TAB_LABELS[t] || t}${newCnt ? ` (${newCnt})` : ""}`;
            return `<button class="btn sm ${t === tab ? "" : "alt"}" data-tab="${esc(t)}">${esc(
              lbl
            )}</button>`;
          })
          .join("")}
      </div>
      ${body}
    </div>
  `;
}

document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-tab],[data-act],[data-edit],[data-del],[data-up],[data-down],[data-toggle],[data-del-lead],[data-clear-img]");
  if (!b) return;
  const d = b.dataset;

  if (d.clearImg) {
    const fieldName = d.clearImg;
    const form = b.closest("form");
    const input = form?.querySelector(`input[name="${fieldName}"]`);
    const fileInput = form?.querySelector(`input[data-upload-for="${fieldName}"]`);
    const previewWrap = b.closest(".img-field")?.querySelector(".img-preview");
    const prevUrl = input?.value?.trim();
    if (input) input.value = "";
    if (fileInput) fileInput.value = "";
    const img = previewWrap?.querySelector("img");
    if (img) img.remove();
    if (previewWrap && !previewWrap.querySelector("span.muted")) {
      const span = document.createElement("span");
      span.className = "muted";
      span.textContent = "No image";
      previewWrap.prepend(span);
    }
    if (prevUrl && sessionUploads.has(prevUrl) && !collectImageUrls(D).has(prevUrl)) {
      await cleanupRemovedUrls([prevUrl]);
    }
    toast("Image cleared. Click Save to apply.");
    return;
  }

  if (d.tab) {
    tab = d.tab;
    editIdx = -1;
    pendingDel = "";
    if (tab === "leads") await loadLeads();
    return renderAdmin();
  }

  if (d.act === "logout") {
    await signOut(auth);
    return;
  }

  if (d.act === "reset-pw") {
    const emailInput = document.querySelector('#login-form input[name="email"]');
    const email = emailInput?.value.trim();
    if (!email) {
      loginErr = "Enter your admin email first, then click Forgot password.";
      return renderLogin();
    }
    try {
      await sendPasswordResetEmail(auth, email);
      toast("Password reset email sent!");
    } catch (err) {
      loginErr = err.message;
      renderLogin();
    }
    return;
  }

  if (d.edit !== undefined) {
    editIdx = Number(d.edit);
    pendingDel = "";
    renderAdmin();
    window.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }

  if (d.act === "cancel-edit") {
    editIdx = -1;
    return renderAdmin();
  }

  if (d.del !== undefined) {
    const key = `${tab}:${d.del}`;
    if (pendingDel !== key) {
      pendingDel = key;
      return renderAdmin();
    }
    const [removed] = D[tab].splice(Number(d.del), 1);
    pendingDel = "";
    editIdx = -1;
    await saveContent("Item deleted from Firebase");
    const cldRes = await cleanupRemovedUrls([removed?.image, removed?.clientLogo]);
    if (cldRes.deleted > 0) toast("Deleted from Firebase & Cloudinary!");
    else if (cldRes.needsSecret) toast("Deleted from Firebase! Add API Secret in Settings to also delete from Cloudinary.");
    return renderAdmin();
  }

  if (d.up !== undefined) {
    const i = Number(d.up);
    if (i > 0) {
      [D[tab][i - 1], D[tab][i]] = [D[tab][i], D[tab][i - 1]];
      await saveContent("Order updated");
      renderAdmin();
    }
    return;
  }

  if (d.down !== undefined) {
    const i = Number(d.down);
    if (i < D[tab].length - 1) {
      [D[tab][i], D[tab][i + 1]] = [D[tab][i + 1], D[tab][i]];
      await saveContent("Order updated");
      renderAdmin();
    }
    return;
  }

  if (d.toggle) {
    D.show[d.toggle] = !D.show[d.toggle];
    await saveContent(`Section "${d.toggle}" ${D.show[d.toggle] ? "visible" : "hidden"}`);
    return renderAdmin();
  }

  if (d.act === "refresh-leads") {
    await loadLeads();
    toast("Leads refreshed");
    return renderAdmin();
  }

  if (d.delLead) {
    await deleteDoc(doc(db, "leads", d.delLead));
    leads = leads.filter((l) => l.id !== d.delLead);
    toast("Lead deleted");
    return renderAdmin();
  }

  if (d.act === "backup-json") {
    const blob = new Blob([JSON.stringify(D, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `mercury-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    return;
  }

  if (d.act === "seed-defaults") {
    await saveContent("Synced to Firestore!");
    return renderAdmin();
  }

  if (d.act === "reset-defaults") {
    if (!confirm("Reset all website text, sections, and items back to the original template?")) return;
    const oldUrls = [...collectImageUrls(D)];
    D = structuredClone(DEF);
    await saveContent("Reset to default template");
    const cldRes = await cleanupRemovedUrls(oldUrls);
    if (cldRes.deleted > 0) toast(`Reset complete · ${cldRes.deleted} Cloudinary image(s) deleted`);
    return renderAdmin();
  }
});

document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const v = Object.fromEntries(new FormData(f));

  if (f.id === "login-form") {
    loginEmail = (v.email || "").trim();
    busy = true;
    loginErr = "";
    renderLogin();
    try {
      await signInWithEmailAndPassword(auth, loginEmail, v.password);
    } catch (err) {
      if (err.code === "auth/invalid-credential" || err.code === "auth/user-not-found" || err.code === "auth/wrong-password") {
        loginErr = "Invalid email or password. Make sure this admin user is created in Firebase Console -> Authentication -> Users.";
      } else if (err.code === "auth/operation-not-allowed") {
        loginErr = "Email/Password sign-in is disabled in Firebase Authentication. Enable it in Firebase Console -> Authentication -> Sign-in method.";
      } else {
        loginErr = err.message || "Sign in failed";
      }
    } finally {
      busy = false;
      if (!auth.currentUser) renderLogin();
    }
    return;
  }

  try {
    if (f.id === "settings-form") {
      const oldImgs = [
        D.settings.logo,
        D.settings.favicon,
        D.settings.ogImage,
        D.settings.heroImage,
        D.settings.approachImage,
        D.settings.processImage,
        D.settings.faqImage
      ];
      D.settings = { ...D.settings, ...v };
      await saveContent("Settings saved & published live!");
      const cldRes = await cleanupRemovedUrls(oldImgs);
      if (cldRes.deleted > 0) toast(`Settings saved · ${cldRes.deleted} old image(s) removed from Cloudinary`);
      else if (cldRes.needsSecret) toast("Settings saved! Add API Secret below to auto-delete old Cloudinary images.");
      renderAdmin();
      return;
    }

    if (f.id === "cloudinary-secret-form") {
      const apiKey = (v.apiKey || CLOUDINARY_DEFAULT.apiKey || "").trim();
      const apiSecret = (v.apiSecret || "").trim() || privateCld.apiSecret;
      if (!apiKey || !apiSecret) {
        toast("Enter both API Key and API Secret");
        return;
      }
      privateCld = { apiKey, apiSecret };
      await setDoc(CLD_PRIVATE_REF, privateCld);
      toast("Cloudinary Delete Credentials saved securely!");
      renderAdmin();
      return;
    }

    if (f.id === "item-form") {
      const prev = editIdx >= 0 ? D[tab][editIdx] : null;
      const oldImgs = [prev?.image, prev?.clientLogo].filter(Boolean);
      if (editIdx < 0) D[tab].push(v);
      else D[tab][editIdx] = v;
      editIdx = -1;
      await saveContent("Item saved & published live!");
      const removed = oldImgs.filter((u) => u !== v.image && u !== v.clientLogo);
      if (removed.length) {
        const cldRes = await cleanupRemovedUrls(removed);
        if (cldRes.deleted > 0) toast("Item saved & old image deleted from Cloudinary!");
        else if (cldRes.needsSecret) toast("Item saved! Add API Secret in Settings to auto-delete old Cloudinary images.");
      }
      renderAdmin();
    }
  } catch (err) {
    toast("Save error: " + (err.message || err));
  }
});

document.addEventListener("change", async (e) => {
  const t = e.target;

  if (t.dataset.leadStatus) {
    const id = t.dataset.leadStatus;
    await updateDoc(doc(db, "leads", id), { status: t.value });
    const item = leads.find((l) => l.id === id);
    if (item) item.status = t.value;
    toast("Lead status updated");
    return;
  }

  if (t.id === "restore-json") {
    const file = t.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed.settings) throw new Error("Invalid backup file");
      D = mergeData(parsed);
      await saveContent("Backup restored to Firestore!");
      renderAdmin();
    } catch (err) {
      toast(err.message || "Invalid JSON backup");
    }
    return;
  }

  if (t.dataset.uploadFor) {
    const file = t.files?.[0];
    if (!file) return;
    const fieldName = t.dataset.uploadFor;
    const form = t.closest("form");
    const input = form?.querySelector(`input[name="${fieldName}"]`);
    const previewWrap = t.closest(".img-field")?.querySelector(".img-preview");
    const prevUrl = input?.value?.trim();

    toast("Optimizing & uploading image...");
    try {
      const { url, bytes } = await uploadToCloudinary(file, fieldName);
      if (input) input.value = url;
      const thumbUrl = resolveImg(url, { thumb: true });
      const img = previewWrap?.querySelector("img");
      if (img) {
        img.src = thumbUrl;
      } else if (previewWrap) {
        previewWrap.querySelector("span.muted")?.remove();
        const newImg = document.createElement("img");
        newImg.src = thumbUrl;
        newImg.alt = "Preview";
        previewWrap.prepend(newImg);
      }
      if (prevUrl && sessionUploads.has(prevUrl) && !collectImageUrls(D).has(prevUrl)) {
        await cleanupRemovedUrls([prevUrl]);
      }
      const kb = Math.max(1, Math.round(bytes / 1024));
      toast(`Uploaded (${kb} KB)! Click Save to publish.`);
    } catch (err) {
      alert(err.message);
      toast("Upload failed");
    }
  }
});

document.addEventListener("input", (e) => {
  const t = e.target;
  if (t.name === "color" && t.closest("#settings-form")) {
    document.documentElement.style.setProperty("--p", t.value || "#5b10d6");
  }
  if (t.name === "seoTitle") {
    const v = t.value.trim() || `${D.settings.name} ${D.settings.nameLine2}`;
    const el1 = $("#prev-seo-title");
    const el2 = $("#prev-og-title");
    if (el1) el1.textContent = v;
    if (el2) el2.textContent = v;
  }
  if (t.name === "seoDescription") {
    const v = t.value.trim() || D.settings.subtext;
    const el1 = $("#prev-seo-desc");
    const el2 = $("#prev-og-desc");
    if (el1) el1.textContent = v;
    if (el2) el2.textContent = v;
  }
  if (!t.dataset?.imgUrl) return;
  if (t.name === "ogImage") {
    const ogPrev = $("#prev-og-img");
    if (ogPrev) ogPrev.src = resolveImg(t.value.trim() || D.settings.heroImage);
  }
  const previewWrap = t.closest(".img-field")?.querySelector(".img-preview");
  if (!previewWrap) return;
  const url = resolveImg(t.value.trim(), { thumb: true });
  const img = previewWrap.querySelector("img");
  if (url) {
    if (img) {
      img.src = url;
    } else {
      previewWrap.querySelector("span.muted")?.remove();
      const newImg = document.createElement("img");
      newImg.src = url;
      newImg.alt = "Preview";
      previewWrap.prepend(newImg);
    }
  } else {
    img?.remove();
    if (!previewWrap.querySelector("span.muted")) {
      const span = document.createElement("span");
      span.className = "muted";
      span.textContent = "No image";
      previewWrap.prepend(span);
    }
  }
});

$("#admin-root").innerHTML = `<div class="admin-wrap"><div class="card login-box" style="text-align:center"><p class="muted">Loading Mercury Admin...</p></div></div>`;

onAuthStateChanged(auth, async (u) => {
  user = u;
  loginErr = "";
  if (u) {
    try {
      await Promise.all([loadContent(), loadLeads(), loadPrivateCld()]);
    } catch (err) {
      toast("Firestore error: " + err.message);
    }
  }
  renderAdmin();
});
