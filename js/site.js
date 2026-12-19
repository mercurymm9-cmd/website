import { doc, onSnapshot, collection, addDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import { db } from "./firebase-config.js?v=8";
import { DEF, ILLUST, SOCIAL_SVGS, esc, resolveImg, safeUrl, renderIcon } from "./defaults.js?v=8";

if (location.hash === "#admin") {
  location.replace("/admin");
}

const $ = (s) => document.querySelector(s);
const CACHE_KEY = "mmm_site_cache_v1";

function loadCachedData() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? mergeData(JSON.parse(raw)) : structuredClone(DEF);
  } catch {
    return structuredClone(DEF);
  }
}

let D = structuredClone(DEF);
let allP = false;
let allT = false;
let leadSentMsg = "";
let slideTimers = [];
let lastAnimatedStatsKey = "";

function mergeData(remote) {
  if (!remote) return structuredClone(DEF);
  return {
    ...structuredClone(DEF),
    ...remote,
    settings: { ...DEF.settings, ...(remote.settings || {}) },
    show: { ...DEF.show, ...(remote.show || {}) }
  };
}

D = loadCachedData();

function absUrl(pathOrUrl) {
  if (!pathOrUrl) return "";
  try {
    return new URL(pathOrUrl, location.origin).href;
  } catch {
    return pathOrUrl;
  }
}

function setMeta(selector, val) {
  const el = document.querySelector(selector);
  if (el && val) el.setAttribute("content", val);
}

function updateSeoAndFavicon(s) {
  const brandTitle = `${s.name} ${s.nameLine2}`.trim() || "Mercury Marketing Media";
  const seoTitle = (s.seoTitle || "").trim() || `${brandTitle} — Digital Marketing & Growth Agency`;
  const seoDesc = (s.seoDescription || "").trim() || s.subtext || "";
  const ogImg = absUrl(resolveImg(s.ogImage || s.heroImage));

  document.title = seoTitle;

  const favUrl = resolveImg(s.favicon || s.logo, { thumb: true });
  if (favUrl) {
    document
      .querySelectorAll('link[rel="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]')
      .forEach((el) => {
        el.href = favUrl;
      });
  }

  setMeta('meta[name="description"]', seoDesc);
  setMeta('meta[name="theme-color"]', s.color);
  setMeta('meta[property="og:site_name"]', brandTitle);
  setMeta('meta[property="og:title"]', seoTitle);
  setMeta('meta[property="og:description"]', seoDesc);
  setMeta('meta[property="og:image"]', ogImg);
  setMeta('meta[name="twitter:title"]', seoTitle);
  setMeta('meta[name="twitter:description"]', seoDesc);
  setMeta('meta[name="twitter:image"]', ogImg);

  const schemaEl = $("#org-schema");
  if (schemaEl) {
    const sameAs = ["instagram", "youtube", "linkedin", "facebook", "twitter"]
      .map((k) => s[k])
      .filter((u) => /^https?:\/\//i.test(u || ""));
    schemaEl.textContent = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "ProfessionalService",
      name: brandTitle,
      url: location.origin + "/",
      logo: absUrl(resolveImg(s.logo)),
      image: ogImg,
      description: seoDesc,
      email: s.email || undefined,
      telephone: s.phone || undefined,
      address: s.location
        ? { "@type": "PostalAddress", addressLocality: s.location, addressCountry: "IN" }
        : undefined,
      sameAs: sameAs.length ? sameAs : undefined
    });
  }
}

function buildSocialLinks(s, light = false) {
  const waDigits = (s.whatsapp || "").replace(/\D/g, "");
  const items = [
    ["instagram", "Instagram", s.instagram],
    ["facebook", "Facebook", s.facebook],
    ["youtube", "YouTube", s.youtube],
    ["linkedin", "LinkedIn", s.linkedin],
    ["twitter", "X (Twitter)", s.twitter],
    ["whatsapp", "WhatsApp", waDigits ? `https://wa.me/${waDigits}` : ""]
  ].filter(([, , url]) => /^https?:\/\//i.test(url || ""));

  if (!items.length) return "";
  return `<div class="social-row">${items
    .map(
      ([k, label, url]) =>
        `<a class="social-btn ${light ? "light" : ""}" href="${esc(
          url
        )}" target="_blank" rel="noopener" aria-label="${esc(label)}" title="${esc(label)}">${
          SOCIAL_SVGS[k] || ""
        }</a>`
    )
    .join("")}</div>`;
}

function buildLeadForm(inline = false) {
  const s = D.settings;
  const waDigits = (s.whatsapp || "").replace(/\D/g, "");
  return `<form class="lead-form" data-inline="${inline ? "1" : "0"}">
    ${inline ? "<h3>Send an Enquiry</h3>" : "<h2>Discuss a project</h2>"}
    <div class="${inline ? "form-grid-2" : ""}">
      <label>Name<input name="name" required placeholder="Your full name"></label>
      <label>Phone<input name="phone" type="tel" required placeholder="+91 ..."></label>
    </div>
    <div class="${inline ? "form-grid-2" : ""}">
      <label>Email<input name="email" type="email" required placeholder="you@company.com"></label>
      <label>Service<select name="service">${D.services
        .map((v) => `<option>${esc(v.title)}</option>`)
        .join("")}</select></label>
    </div>
    <label>Message<textarea name="message" rows="${inline ? "2" : "3"}" placeholder="Tell us about your business goals"></textarea></label>
    <button class="btn" type="submit">${waDigits ? "Send Enquiry & Chat on WhatsApp →" : "Send Enquiry →"}</button>
    ${inline && leadSentMsg ? `<div class="lead-msg-ok">${esc(leadSentMsg)}</div>` : ""}
  </form>`;
}

function render2dVisual(customUrl, fallbackSvg) {
  const resolved = customUrl ? resolveImg(customUrl) : "";
  if (resolved) {
    return `<div class="illust-wrap"><img src="${esc(resolved)}" alt="" loading="lazy"></div>`;
  }
  return `<div class="illust-wrap">${fallbackSvg}</div>`;
}

function animateStatValue(el, rawVal) {
  const m = String(rawVal || "").trim().match(/^([^\d.-]*)(\d[\d,]*(?:\.\d+)?)(.*)$/);
  if (!m) {
    el.textContent = rawVal;
    return;
  }
  const [, prefix, numStr, suffix] = m;
  const target = parseFloat(numStr.replace(/,/g, ""));
  if (!Number.isFinite(target) || target === 0) {
    el.textContent = rawVal;
    return;
  }
  const decimals = numStr.includes(".") ? numStr.split(".")[1].length : 0;
  const useCommas = numStr.includes(",");
  const dur = 1300;
  const start = performance.now();

  const tick = (now) => {
    const t = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - t, 3);
    const val = target * eased;
    let formatted = decimals > 0 ? val.toFixed(decimals) : String(Math.round(val));
    if (useCommas) {
      const [intPart, decPart] = formatted.split(".");
      formatted = Number(intPart).toLocaleString("en-US") + (decPart ? "." + decPart : "");
    }
    el.textContent = `${prefix}${formatted}${suffix}`;
    if (t < 1) requestAnimationFrame(tick);
    else el.textContent = rawVal;
  };
  requestAnimationFrame(tick);
}

function setupSlidersAndReveal() {
  slideTimers.forEach((id) => clearInterval(id));
  slideTimers = [];

  const attachAutoSlide = (trackId, ms) => {
    const el = document.getElementById(trackId);
    if (!el || el.children.length <= 1) return;
    let paused = false;
    el.addEventListener("mouseenter", () => (paused = true));
    el.addEventListener("mouseleave", () => (paused = false));
    el.addEventListener("touchstart", () => (paused = true), { passive: true });
    el.addEventListener("touchend", () => (paused = false), { passive: true });

    const id = setInterval(() => {
      if (paused || document.hidden) return;
      const step = Math.min(360, el.clientWidth * 0.85);
      if (el.scrollLeft + el.clientWidth >= el.scrollWidth - 8) {
        el.scrollTo({ left: 0, behavior: "smooth" });
      } else {
        el.scrollBy({ left: step, behavior: "smooth" });
      }
    }, ms);
    slideTimers.push(id);
  };

  if (!allP) attachAutoSlide("proj-track", 3400);
  if (!allT) attachAutoSlide("story-track", 4200);

  const statsStrip = document.querySelector(".stats-strip");
  const statsEls = [...document.querySelectorAll("[data-stat]")];
  const statsKey = statsEls.map((el) => el.dataset.stat).join("|");
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  const runStatsAnimation = () => {
    if (!statsEls.length || statsKey === lastAnimatedStatsKey) return;
    lastAnimatedStatsKey = statsKey;
    if (reducedMotion) return;
    statsEls.forEach((el) => animateStatValue(el, el.dataset.stat));
  };

  const reveals = document.querySelectorAll(".reveal");
  if (!("IntersectionObserver" in window)) {
    reveals.forEach((el) => el.classList.add("in"));
    runStatsAnimation();
    return;
  }
  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("in");
          if (entry.target.contains(statsStrip)) runStatsAnimation();
          io.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.08 }
  );
  reveals.forEach((el) => io.observe(el));
}

function renderSite() {
  const s = D.settings;
  const on = (k) => D.show[k] && (!Array.isArray(D[k]) || D[k].length > 0);

  document.documentElement.style.setProperty("--p", s.color || "#5b10d6");
  updateSeoAndFavicon(s);

  const logo = `<a class="brand" href="#top"><img src="${esc(resolveImg(s.logo, { thumb: true }))}" alt="${esc(
    s.name
  )}"><span>${esc(s.name)}<small>${esc(s.nameLine2)}</small></span></a>`;

  const links = [
    ["top", "Home"],
    ["services", "Services"],
    ["process", "Process"],
    ["approach", "About"],
    ["projects", "Our Work"],
    ["testimonials", "Client Stories"],
    ["insights", "Insights"],
    ["faqs", "FAQ"],
    ["contact", "Contact"]
  ].filter(([id]) => id === "top" || on(id));

  const headerNavIds = new Set(["services", "approach", "projects", "testimonials", "insights", "contact"]);
  const nav = links
    .filter(([id]) => headerNavIds.has(id))
    .map(([id, t]) => {
      const sub = id === "services" ? D.services : id === "insights" ? D.insights : null;
      return sub
        ? `<span class="dd"><a href="#${id}">${t} ▾</a><div>${sub
            .map((x, i) => `<a href="#${id}" data-open="${id}:${i}">${esc(x.title)}</a>`)
            .join("")}</div></span>`
        : `<a href="#${id}">${t}</a>`;
    })
    .join("");

  const head = (tag, title, text, btn = "") =>
    `<div class="head ${btn ? "" : "center"}"><div ${
      btn ? 'style="margin:auto;text-align:center"' : ""
    }><span class="tag">${tag}</span><h2>${title}</h2><p>${text}</p></div>${btn}</div>`;

  const sec = (id, h) =>
    on(id) ? `<section id="${id}" class="reveal"><div class="w">${h()}</div></section>` : "";

  const stats = [
    [s.stat1Value, s.stat1Label],
    [s.stat2Value, s.stat2Label],
    [s.stat3Value, s.stat3Label],
    [s.stat4Value, s.stat4Label]
  ].filter(([v, l]) => (v || "").trim() && (l || "").trim());

  const brandLogosHtml = D.brands
    .map((x) => {
      const img = `<img src="${esc(resolveImg(x.image, { thumb: true }))}" alt="${esc(x.name)}" loading="lazy">`;
      const url = safeUrl(x.link);
      return url
        ? `<a class="brand-item" href="${url}" target="_blank" rel="noopener" title="${esc(x.name)}">${img}</a>`
        : `<span class="brand-item" title="${esc(x.name)}">${img}</span>`;
    })
    .join("");

  const projectCards = D.projects
    .map((x, i) => {
      const url = safeUrl(x.link);
      const cLogo = x.clientLogo ? resolveImg(x.clientLogo, { thumb: true }) : "";
      const badge = cLogo ? `<span class="proj-logo"><img src="${esc(cLogo)}" alt=""></span>` : "";
      const metric = x.results ? `<span class="proj-metric">${esc(x.results)}</span>` : "";
      const inner = `${badge}<img src="${esc(resolveImg(x.image))}" alt="${esc(
        x.title
      )}" loading="lazy"><div><b>${esc(x.title)}</b><p>${esc(x.category)}</p>${metric}</div>`;
      return url
        ? `<a href="${url}" target="_blank" rel="noopener" class="card proj">${inner}</a>`
        : `<article class="card proj" data-open="projects:${i}">${inner}</article>`;
    })
    .join("");

  const quoteCards = D.testimonials
    .map(
      (x) => `<div class="card quote">
        <div>
          <div class="quote-stars" aria-label="5 out of 5 stars">★★★★★</div>
          <p>“${esc(x.quote)}”</p>
        </div>
        <div class="who">
          ${x.image ? `<img src="${esc(resolveImg(x.image, { thumb: true }))}" alt="${esc(x.name)}" loading="lazy">` : ""}
          <span><b>${esc(x.name)}</b><br><small>${esc(x.business)}</small></span>
        </div>
      </div>`
    )
    .join("");

  const waDigits = (s.whatsapp || "").replace(/\D/g, "");
  const mapQuery = encodeURIComponent(s.location || "Siddipet, Telangana");
  const embedMapSrc =
    safeUrl(s.mapEmbedUrl) ||
    `https://maps.google.com/maps?q=${mapQuery}&t=&z=14&ie=UTF8&iwloc=&output=embed`;
  const externalMapHref =
    safeUrl(s.mapLink) || `https://www.google.com/maps/search/?api=1&query=${mapQuery}`;

  $("#site").innerHTML = `
    <header>
      <div class="w">
        ${logo}
        <nav>
          ${nav}
          <button class="btn sm nav-mobile-cta" data-open="form">Discuss a Project →</button>
        </nav>
        <button class="btn head-cta" data-open="form">Discuss a Project →</button>
        <button class="btn alt sm" id="menu" aria-label="Toggle menu">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
        </button>
      </div>
    </header>

    <div class="hero" id="top">
      <div class="w">
        <div>
          <span class="tag">${esc(s.badge)}</span>
          <h1>${esc(s.headline)}<em>${esc(s.highlight)}</em></h1>
          <p>${esc(s.subtext)}</p>
          <button class="btn" data-open="form">Talk to our team →</button>
          ${on("services") ? '<a class="btn alt" href="#services">Explore services</a>' : ""}
        </div>
        <div class="hero-media">
          <img src="${esc(resolveImg(s.heroImage))}" alt="Marketing team at work" loading="eager" fetchpriority="high" decoding="async">
          ${
            s.stat3Value
              ? `<div class="hero-badge"><span>📈</span><span><b>${esc(s.stat3Value)}</b> ${esc(
                  s.stat3Label || "Growth"
                )}</span></div>`
              : ""
          }
        </div>
      </div>
    </div>

    ${
      D.show.stats && stats.length
        ? `<section class="reveal" style="padding-top:12px;padding-bottom:18px">
            <div class="w">
              <div class="stats-strip">
                ${stats
                  .map(
                    ([v, l]) =>
                      `<div class="stat-item"><b data-stat="${esc(v)}">${esc(v)}</b><span>${esc(
                        l
                      )}</span></div>`
                  )
                  .join("")}
              </div>
            </div>
          </section>`
        : ""
    }

    ${
      on("brands")
        ? `<section id="brands" class="reveal" style="padding:10px 0 20px">
            <div class="w">
              <div class="brands-band">
                <b class="brands-label">${esc(s.brandsTitle || "Trusted by Innovative Brands")}</b>
                <div class="marquee" aria-label="Client brands">
                  <div class="marquee-track">
                    ${brandLogosHtml}${brandLogosHtml}
                  </div>
                </div>
              </div>
            </div>
          </section>`
        : ""
    }

    ${sec(
      "services",
      () =>
        head(
          esc(s.servicesTag || "Our Services"),
          `${esc(s.servicesTitle || "Comprehensive")} <em>${esc(
            s.servicesHighlight || "Digital Marketing"
          )}</em> ${esc(s.servicesTitleEnd || "Solutions")}`,
          esc(s.servicesSubtext || "From strategy to success — we’ve got you covered.")
        ) +
        `<div class="g">${D.services
          .map((x, i) => {
            const svcImg = x.image ? resolveImg(x.image, { width: 560 }) : "";
            return `<button class="card svc" data-open="services:${i}">
              ${
                svcImg
                  ? `<div class="svc-media"><img src="${esc(svcImg)}" alt="${esc(
                      x.title
                    )}" loading="lazy" decoding="async"></div>`
                  : `<div class="svc-top">${renderIcon(x.icon)}<i>Learn more →</i></div>`
              }
              <h3>${esc(x.title)}</h3>
              <p>${esc(x.description)}</p>
              ${svcImg ? `<i>Learn more →</i>` : ""}
            </button>`;
          })
          .join("")}</div>`
    )}

    ${
      on("process")
        ? `<section id="process" class="reveal">
            <div class="w">
              ${head(
                esc(s.processTag || "How We Work"),
                esc(s.processTitle || "Our 4-Step Growth Blueprint"),
                esc(s.processSubtext || "A transparent, repeatable system built to turn clicks into loyal customers.")
              )}
              <div class="process-grid">
                ${render2dVisual(s.processImage, ILLUST.process2d)}
                <div class="steps-list">
                  ${D.process
                    .map(
                      (x, i) => `<div class="step-card">
                        ${renderIcon(x.icon, x.image)}
                        <div>
                          <span class="step-num">STEP ${esc(x.step || String(i + 1).padStart(2, "0"))}</span>
                          <h3 style="font-size:1.02rem;margin-bottom:4px">${esc(x.title)}</h3>
                          <p style="color:#4f4875;font-size:.92rem">${esc(x.description)}</p>
                        </div>
                      </div>`
                    )
                    .join("")}
                </div>
              </div>
            </div>
          </section>`
        : ""
    }

    ${
      on("approach")
        ? `<section id="approach" class="reveal">
            <div class="w approach">
              <img src="${esc(resolveImg(s.approachImage))}" alt="${esc(s.approachTitle)}" loading="lazy">
              <div>
                <span class="tag">${esc(s.approachTag || "Our Approach")}</span>
                <h2>${esc(s.approachTitle)}</h2>
                <p style="margin:8px 0 16px">${esc(s.approachText)}</p>
                <button class="btn" data-open="about">Know More →</button>
              </div>
              <ul>
                ${D.points.map((x) => `<li>${renderIcon(x.icon, x.image)}${esc(x.title)}</li>`).join("")}
              </ul>
            </div>
          </section>`
        : ""
    }

    ${sec(
      "projects",
      () =>
        head(
          esc(s.projectsTag || "Our Work"),
          esc(s.projectsTitle || "Projects That Make an Impact"),
          esc(s.projectsSubtext || "Explore some of our successful projects and creative work."),
          `<div class="slider-bar">
            ${
              !allP
                ? `<button class="slide-btn" type="button" data-slide="proj-track:-1" aria-label="Previous projects">←</button>
                   <button class="slide-btn" type="button" data-slide="proj-track:1" aria-label="Next projects">→</button>`
                : ""
            }
            <button class="btn alt sm" data-act="allP">${allP ? "Slide View" : "View All Grid"}</button>
          </div>`
        ) +
        (allP
          ? `<div class="g">${projectCards}</div>`
          : `<div class="slide-track" id="proj-track">${projectCards}</div>`)
    )}

    ${sec(
      "testimonials",
      () => `<div class="stories">
        <div>
          <span class="tag">${esc(s.testimonialsTag || "Client Stories")}</span>
          <h2>${esc(s.testimonialsTitle || "What Our Clients Say")}</h2>
          <p style="margin:8px 0 14px">${esc(
            s.testimonialsSubtext ||
              "Real stories. Real results. Hear from the businesses that grew with Mercury."
          )}</p>
          <div class="slider-bar">
            ${
              !allT
                ? `<button class="slide-btn" type="button" data-slide="story-track:-1" aria-label="Previous story">←</button>
                   <button class="slide-btn" type="button" data-slide="story-track:1" aria-label="Next story">→</button>`
                : ""
            }
            <button class="btn alt sm" data-act="allT">${allT ? "Slide View" : "View All"}</button>
          </div>
        </div>
        ${
          allT
            ? `<div class="quotes">${quoteCards}</div>`
            : `<div class="slide-track" id="story-track">${quoteCards}</div>`
        }
        <div class="google">
          <b>★ Verified Reviews</b>
          <p style="margin:8px 0 12px">Check out our client ratings & reviews on Google.</p>
          ${
            safeUrl(s.googleReviews)
              ? `<a class="btn alt sm" href="${safeUrl(
                  s.googleReviews
                )}" target="_blank" rel="noopener">View Reviews →</a>`
              : `<a class="btn alt sm" href="${externalMapHref}" target="_blank" rel="noopener">Find us on Google →</a>`
          }
        </div>
      </div>`
    )}

    ${sec(
      "insights",
      () =>
        head(
          esc(s.insightsTag || "Insights"),
          esc(s.insightsTitle || "Marketing Tips, Trends & Expert Advice"),
          esc(s.insightsSubtext || "Stay ahead with the latest digital marketing insights.")
        ) +
        `<div class="g g3">${D.insights
          .map(
            (x, i) => `<article class="card post">
              <img src="${esc(resolveImg(x.image))}" alt="${esc(x.title)}" loading="lazy">
              <div>
                <b>${esc(x.title)}</b>
                ${x.article ? `<p class="post-excerpt">${esc(x.article)}</p>` : ""}
                <button data-open="insights:${i}">Read More →</button>
              </div>
            </article>`
          )
          .join("")}</div>`
    )}

    ${
      on("faqs")
        ? `<section id="faqs" class="reveal">
            <div class="w">
              ${head(
                esc(s.faqTag || "FAQs"),
                esc(s.faqTitle || "Frequently Asked Questions"),
                esc(s.faqSubtext || "Everything you need to know before starting your growth campaign with us.")
              )}
              <div class="faq-grid">
                <div class="faq-list">
                  ${D.faqs
                    .map(
                      (x, i) => `<details class="faq-item" ${i === 0 ? "open" : ""}>
                        <summary>${esc(x.question)}</summary>
                        <p>${esc(x.answer)}</p>
                      </details>`
                    )
                    .join("")}
                </div>
                ${render2dVisual(s.faqImage, ILLUST.faq2d)}
              </div>
            </div>
          </section>`
        : ""
    }

    ${
      D.show.auditCta
        ? `<section class="reveal" style="padding:18px 0">
            <div class="w">
              <div class="audit-banner">
                <div>
                  <span class="tag">${esc(s.auditTag || "Free Growth Audit")}</span>
                  <h2>${esc(s.auditTitle || "Ready to Scale Your Leads & Revenue?")}</h2>
                  <p>${esc(
                    s.auditText ||
                      "Get a free 15-minute website, SEO & ad funnel audit from our performance marketing team."
                  )}</p>
                </div>
                <button class="btn" data-open="form">${esc(
                  s.auditBtn || "Claim Free Growth Audit →"
                )}</button>
              </div>
            </div>
          </section>`
        : ""
    }

    ${
      on("contact")
        ? `<section id="contact" class="reveal">
            <div class="w">
              <div class="contact-grid">
                <div class="contact-card">
                  <span class="tag">Contact Us</span>
                  <h2>${esc(s.contactTitle || "Let’s Grow Together")}</h2>
                  <p style="margin:6px 0 0;color:#4f4875">${esc(
                    s.contactSubtext ||
                      "Ready to scale your brand? Reach out via WhatsApp, email, or visit us."
                  )}</p>
                  <div class="contact-list">
                    <a class="contact-item" href="${externalMapHref}" target="_blank" rel="noopener">
                      <span class="c-ico">📍</span>
                      <span>${esc(s.location)}</span>
                    </a>
                    <a class="contact-item" href="tel:${esc(s.phone.replace(/\s/g, ""))}">
                      <span class="c-ico">📞</span>
                      <span>${esc(s.phone)}</span>
                    </a>
                    <a class="contact-item" href="mailto:${esc(s.email)}">
                      <span class="c-ico">✉️</span>
                      <span>${esc(s.email)}</span>
                    </a>
                  </div>
                  ${buildSocialLinks(s, true)}
                  <div style="margin-top:18px;padding-top:16px;border-top:1px solid var(--line)">
                    ${buildLeadForm(true)}
                  </div>
                </div>

                <div class="map-card">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
                    <div>
                      <span class="tag" style="margin-bottom:4px">Location Map</span>
                      <h3 style="font-size:1.15rem">${esc(s.location)}</h3>
                    </div>
                    <a class="btn alt sm" href="${externalMapHref}" target="_blank" rel="noopener">Get Directions ↗</a>
                  </div>
                  <iframe
                    class="map-frame"
                    src="${embedMapSrc}"
                    title="Office Location Map"
                    loading="lazy"
                    referrerpolicy="no-referrer-when-downgrade"
                    allowfullscreen
                  ></iframe>
                </div>
              </div>
            </div>
          </section>`
        : ""
    }

    <footer>
      <div class="w">
        <div class="footer-grid">
          <div class="footer-col">
            ${logo}
            <p style="margin:12px 0 14px;color:#d6d0f0;font-size:.88rem;max-width:36ch">${esc(
              s.seoDescription || s.subtext
            )}</p>
            ${buildSocialLinks(s, false)}
          </div>
          <div class="footer-col">
            <h4>Quick Links</h4>
            <div class="footer-links">
              ${links.map(([id, t]) => `<a href="#${id}">${t}</a>`).join("")}
            </div>
          </div>
          <div class="footer-col">
            <h4>Get in Touch</h4>
            <div class="footer-links">
              <a href="${externalMapHref}" target="_blank" rel="noopener">📍 ${esc(s.location)}</a>
              <a href="tel:${esc(s.phone.replace(/\s/g, ""))}">📞 ${esc(s.phone)}</a>
              <a href="mailto:${esc(s.email)}">✉️ ${esc(s.email)}</a>
            </div>
          </div>
        </div>
        <div class="footer-bottom">
          <span>© ${new Date().getFullYear()} ${esc(s.name)} ${esc(
    s.nameLine2
  )}. All Rights Reserved.</span>
          <span>Made with ❤️ in India · <a href="/admin" style="opacity:.75">Admin</a></span>
        </div>
      </div>
    </footer>

    ${
      waDigits
        ? `<a class="wa-float" href="https://wa.me/${esc(
            waDigits
          )}" target="_blank" rel="noopener" aria-label="Chat on WhatsApp" title="Chat on WhatsApp">${
            SOCIAL_SVGS.whatsapp
          }</a>`
        : ""
    }
  `;

  setupSlidersAndReveal();
}

function openModal(key) {
  const [k, i] = key.split(":");
  const x = D[k] && D[k][Number(i)];
  const s = D.settings;
  const enquire = '<button class="btn" data-open="form">Enquire now</button>';

  let h = "";
  if (k === "form") {
    h = buildLeadForm(false);
  } else if (k === "about") {
    h = `<h2>${esc(s.approachTitle)}</h2><p style="margin:12px 0">${esc(
      s.approachText
    )}</p>${enquire}`;
  } else if (k === "projects" && x) {
    h = `${x.image ? `<img src="${esc(resolveImg(x.image))}" alt="${esc(x.title)}" style="border-radius:10px;margin-bottom:12px;width:100%;max-height:360px;object-fit:contain;background:#f8f6fd">` : ""}
      <span class="tag">${esc(x.category)}</span>
      ${x.results ? `<span class="proj-metric" style="margin-left:6px">${esc(x.results)}</span>` : ""}
      <h2>${esc(x.title)}</h2>
      <p style="margin:10px 0 14px">Want similar growth results for your brand? Talk to our team.</p>
      ${enquire}`;
  } else if (x) {
    h = `<h2>${esc(x.title)}</h2><p style="margin:12px 0;white-space:pre-line">${esc(
      x.description || x.article
    )}</p>${enquire}`;
  } else {
    return;
  }

  const b = $("#box");
  b.innerHTML =
    h + ' <button class="btn alt" type="button" data-act="close" style="margin-top:10px">Close</button>';
  if (!b.open) b.showModal();
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("button, nav a, [data-open]");
  if (!b) return;
  const d = b.dataset;

  if (b.id === "menu") return $("nav").classList.toggle("open");
  if (b.closest("nav") && b.tagName === "A") $("nav").classList.remove("open");
  if (d.open) {
    e.preventDefault();
    $("nav")?.classList.remove("open");
    return openModal(d.open);
  }
  if (d.slide) {
    const [id, dir] = d.slide.split(":");
    const track = document.getElementById(id);
    if (track) {
      const step = Math.min(360, track.clientWidth * 0.85) * Number(dir);
      track.scrollBy({ left: step, behavior: "smooth" });
    }
    return;
  }
  if (d.act === "close") return $("#box").close();
  if (d.act === "allP") {
    allP = !allP;
    return renderSite();
  }
  if (d.act === "allT") {
    allT = !allT;
    return renderSite();
  }
});

document.addEventListener("submit", async (e) => {
  if (!e.target.classList.contains("lead-form")) return;
  e.preventDefault();
  const form = e.target;
  const v = Object.fromEntries(new FormData(form));
  const isInline = form.dataset.inline === "1";

  try {
    await addDoc(collection(db, "leads"), {
      name: v.name || "",
      phone: v.phone || "",
      email: v.email || "",
      service: v.service || "",
      message: v.message || "",
      status: "new",
      createdAt: serverTimestamp()
    });
  } catch (err) {
    console.warn("Could not save lead to Firestore:", err);
  }

  const wa = (D.settings.whatsapp || "").replace(/\D/g, "");
  if (wa) {
    window.open(
      `https://wa.me/${wa}?text=${encodeURIComponent(
        `New enquiry\nName: ${v.name}\nPhone: ${v.phone}\nEmail: ${v.email || "-"}\nService: ${
          v.service
        }\n${v.message || ""}`
      )}`,
      "_blank"
    );
  }

  form.reset();
  if (isInline) {
    leadSentMsg = "Thank you! Your enquiry has been received. Our team will reach out shortly.";
    renderSite();
  } else {
    $("#box").close();
  }
});

renderSite();

function revealBoot() {
  document.getElementById("boot-cloak")?.remove();
}

onSnapshot(
  doc(db, "site", "content"),
  (snap) => {
    if (snap.exists()) {
      D = mergeData(snap.data());
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(D));
      } catch {}
      renderSite();
    }
    revealBoot();
  },
  (err) => {
    console.warn("Firestore live sync unavailable, using defaults:", err);
    revealBoot();
  }
);
