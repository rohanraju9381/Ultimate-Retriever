const API = window.location.protocol === "file:" ? "http://127.0.0.1:8000" : "";
const $ = id => document.getElementById(id);
let mine = [];
try { mine = JSON.parse(localStorage.getItem("reports")) || []; } catch {}

function el(tag, text, parent, className) {
  const node = document.createElement(tag);
  node.textContent = text; // textContent blocks script injection
  if (className) node.className = className;
  parent.append(node);
  return node;
}

async function call(path, options = {}, token) {
  if (token) options.headers = { ...options.headers, "x-token": token };
  let res;
  try { res = await fetch(API + path, options); }
  catch { throw new Error("Cannot reach the backend server."); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Request failed. Check your inputs.");
  return data;
}

function button(label, parent, action) {
  const b = el("button", label, parent);
  b.type = "button";
  b.onclick = async () => {
    b.disabled = true;
    try { await action(); } catch (e) { $("msg").textContent = e.message; }
    b.disabled = false;
  };
  return b;
}

async function verify(match, token, box) {
  const { questions } = await call(`/matches/${match.id}/questions`, { method: "POST" }, token);
  box.replaceChildren();
  const inputs = questions.map(q => {
    const label = el("label", q, box, "field");
    const input = el("input", "", label);
    input.maxLength = 300;
    input.required = true;
    return input;
  });
  button("Submit answers", box, async () => {
    const out = await call(`/matches/${match.id}/answers`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answers: inputs.map(i => i.value) })
    }, token);
    $("msg").textContent = {
      verified: "Verified. See your notifications.",
      review: "Sent to the finder for review.",
      rejected: "Claim rejected."
    }[out.status] || "Not enough to verify. Try again with more detail.";
    await render();
  });
}

async function render() {
  const listEl = $("list");
  if (!mine.length) {
    listEl.replaceChildren();
    el("p", "No reports yet. Submit one using the form above.", listEl, "empty-state");
    return;
  }
  listEl.setAttribute("aria-busy", "true");
  const results = await Promise.allSettled(mine.map(r => call(`/items/${r.id}`, {}, r.token)));
  const cards = [];
  results.forEach((res, idx) => {
    const r = mine[idx];
    const card = document.createElement("article");
    if (res.status !== "fulfilled") {
      el("h3", `${r.kind.toUpperCase()}: Report unavailable`, card);
      el("p", res.reason?.message || "Could not load report.", card);
      cards.push(card);
      return;
    }
    const data = res.value;
    cards.push(card);
    el("h3", `${r.kind.toUpperCase()}: ${data.title} (${data.status})`, card);
    data.notifications.forEach(n => el("p", n.message, card));
    for (const m of data.matches) {
      const box = el("div", "", card, "match-box");
      el("strong", `Match ${Math.round(m.score)}% • ${m.status}`, box);
      const post = async path => {
        await call(`/matches/${m.id}/${path}`, { method: "POST" }, r.token);
        await render();
      };
      if (r.kind === "lost" && m.status === "suggested") {
        button("Prove it's mine", box, () => verify(m, r.token, box));
      }
      if (r.kind === "found" && m.status === "review") {
        m.questions.forEach((q, i) => el("p", `${q} Answer: ${m.answers[i]}`, box));
        button("Approve claim", box, () => post("review?accept=true"));
        button("Reject claim", box, () => post("review?accept=false"));
      }
      if (r.kind === "found" && m.status === "verified") {
        const code = el("input", "", box);
        code.placeholder = "Owner's 6-digit code";
        code.setAttribute("aria-label", "Owner's 6-digit handover code");
        code.inputMode = "numeric";
        code.maxLength = 6;
        button("Confirm handover", box, () => post(`handover?code=${encodeURIComponent(code.value)}`));
      }
    }
  });
  listEl.replaceChildren(...cards);
  listEl.removeAttribute("aria-busy");
}

// Kind switcher pills synced with hidden <select name="kind">
const kindSelect = $("kind-select");
const kindBtns = document.querySelectorAll(".kind-btn");
const setKind = kind => {
  kindSelect.value = kind;
  kindBtns.forEach(b => {
    const active = b.dataset.kind === kind;
    b.classList.toggle("active", active);
    b.setAttribute("aria-pressed", String(active));
  });
};
kindBtns.forEach(btn => btn.addEventListener("click", () => setKind(btn.dataset.kind)));

$("form").onsubmit = async e => {
  e.preventDefault();
  const form = e.target;
  const send = form.querySelector(".btn-submit");
  const body = new FormData(form);
  const kind = body.get("kind");
  body.delete("kind");
  send.disabled = true;
  $("msg").textContent = "The detective agents are searching…";
  try {
    const out = await call(`/items/${kind}`, { method: "POST", body });
    mine.unshift({ id: out.id, token: out.token, kind });
    try { localStorage.setItem("reports", JSON.stringify(mine)); } catch {}
    form.reset();
    setKind("lost");
    $("msg").textContent = `Report saved. New matches: ${out.new_matches}`;
    await render();
  } catch (err) {
    $("msg").textContent = err.message;
  }
  send.disabled = false;
};

const refresh = () => render().catch(e => { $("msg").textContent = e.message; });
$("refresh").onclick = refresh;
refresh();

// Live backend status check
call("/health")
  .then(h => {
    const pill = $("status-pill");
    pill.textContent = h.ai_enabled ? "AI Detective Online" : "Server Online";
    pill.classList.add("online");
  })
  .catch(() => {
    $("status-pill").textContent = "Offline";
  });

// ---------- Lenis Smooth Scroll & Kinetic Animations ----------
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const progressBar = document.querySelector(".scroll-progress-bar");
const floatingTags = [...document.querySelectorAll(".tag")];
const marqueeTrack = $("marquee-track");

if (window.Lenis && !calm) {
  const lenis = new Lenis({
    lerp: 0.08,
    smoothWheel: true,
    anchors: true
  });

  lenis.on("scroll", ({ scroll, velocity, progress }) => {
    if (progressBar) {
      progressBar.style.transform = `scaleX(${Math.min(1, Math.max(0, progress))})`;
    }
    floatingTags.forEach(tag => {
      const speed = parseFloat(tag.dataset.speed || "0.25");
      const rot = parseFloat(tag.dataset.rot || "0.02");
      const y = scroll * speed;
      const r = scroll * rot + Math.max(-6, Math.min(6, velocity * 0.15));
      tag.style.transform = `translate3d(0, ${y}px, 0) rotate(${r}deg)`;
    });
    if (marqueeTrack && marqueeTrack.parentElement) {
      const skew = Math.max(-4, Math.min(4, velocity * 0.06));
      marqueeTrack.parentElement.style.transform = `skewY(${skew * 0.25}deg)`;
    }
  });

  const raf = time => {
    lenis.raf(time);
    requestAnimationFrame(raf);
  };
  requestAnimationFrame(raf);
}

// Magnetic hover effect on primary CTAs (pointer devices only)
if (!calm && matchMedia("(hover: hover)").matches) {
  document.querySelectorAll(".cta-primary, .btn-submit").forEach(elBtn => {
    elBtn.addEventListener("mousemove", e => {
      const rect = elBtn.getBoundingClientRect();
      const dx = (e.clientX - rect.left - rect.width / 2) * 0.12;
      const dy = (e.clientY - rect.top - rect.height / 2) * 0.18;
      elBtn.style.transform = `translate(${dx}px, ${dy - 2}px)`;
    });
    elBtn.addEventListener("mouseleave", () => {
      elBtn.style.transform = "";
    });
  });
}

// Staggered reveal on scroll
const watcher = new IntersectionObserver(entries => {
  entries.forEach(e => {
    if (e.isIntersecting) {
      e.target.classList.add("show");
      watcher.unobserve(e.target);
    }
  });
}, { threshold: 0.08 });

document.documentElement.classList.add("js");
document.querySelectorAll(".reveal").forEach(n => watcher.observe(n));

// ---------- Interactive Campus Map ----------
if (window.L) {
  const map = L.map("map").setView([17.385, 78.4867], 12);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "© OpenStreetMap contributors",
    maxZoom: 19
  }).addTo(map);
  let pin, latest = 0;

  const choose = async ({ lat, lng }) => {
    const id = ++latest;
    pin?.remove();
    $("lat").value = lat;
    $("lng").value = L.latLng(lat, lng).wrap().lng;
    pin = L.circleMarker([lat, lng], {
      radius: 10,
      color: "#161616",
      fillColor: "#8a2be2",
      fillOpacity: 1,
      weight: 3
    }).addTo(map);
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}`);
      const data = await res.json();
      const place = data.display_name.split(",").slice(0, 2).join(",");
      if (id === latest) $("location").value = place.slice(0, 200);
    } catch {
      $("msg").textContent = "Could not name that spot. Type the location instead.";
    }
  };

  map.on("click", e => choose(e.latlng));
  $("locate").onclick = () => {
    if (!navigator.geolocation) {
      $("msg").textContent = "Location is not available. Tap the map instead.";
      return;
    }
    navigator.geolocation.getCurrentPosition(p => {
      const spot = { lat: p.coords.latitude, lng: p.coords.longitude };
      map.setView(spot, 17);
      choose(spot);
    }, () => {
      $("msg").textContent = "Location access failed. Tap the map instead.";
    });
  };
  $("form").addEventListener("reset", () => {
    latest++;
    pin?.remove();
    $("lat").value = "";
    $("lng").value = "";
  });
} else {
  $("map").hidden = true;
  $("locate").hidden = true;
}

// ---------- Vibrant Cursor Background Effects ----------
const canvas = $("cursor-canvas");
const ring = $("cursor-ring");
if (canvas && !calm) {
  const ctx = canvas.getContext("2d");
  let w = 0, h = 0, dpr = 1;
  const pointer = { x: -999, y: -999, tx: -999, ty: -999, active: false };
  const particles = [];
  const palette = ["#8a2be2", "#a855f7", "#e040fb", "#22d3ee"];

  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  window.addEventListener("resize", resize);

  const onMove = e => {
    const prevX = pointer.tx;
    const prevY = pointer.ty;
    pointer.tx = e.clientX;
    pointer.ty = e.clientY;
    if (!pointer.active) {
      pointer.x = pointer.tx;
      pointer.y = pointer.ty;
      pointer.active = true;
      ring?.classList.add("visible");
    }
    const speed = Math.hypot(pointer.tx - prevX, pointer.ty - prevY);
    const count = Math.min(5, Math.max(1, Math.floor(speed / 8)));
    for (let i = 0; i < count; i++) {
      particles.push({
        x: pointer.tx + (Math.random() - 0.5) * 14,
        y: pointer.ty + (Math.random() - 0.5) * 14,
        vx: (Math.random() - 0.5) * 1.6,
        vy: (Math.random() - 0.5) * 1.6 - 0.3,
        size: 3.5 + Math.random() * 5.5,
        alpha: 0.85,
        color: palette[(Math.random() * palette.length) | 0]
      });
    }
    if (particles.length > 100) particles.splice(0, particles.length - 100);
  };

  window.addEventListener("mousemove", onMove, { passive: true });
  window.addEventListener("pointermove", onMove, { passive: true });

  document.addEventListener("mouseleave", () => {
    pointer.active = false;
    ring?.classList.remove("visible");
  });

  document.querySelectorAll("a, button, .step-card, input, select, textarea").forEach(elItem => {
    elItem.addEventListener("mouseenter", () => ring?.classList.add("active"));
    elItem.addEventListener("mouseleave", () => ring?.classList.remove("active"));
  });

  const draw = () => {
    if (document.hidden) {
      requestAnimationFrame(draw);
      return;
    }
    ctx.clearRect(0, 0, w, h);

    if (pointer.active) {
      pointer.x += (pointer.tx - pointer.x) * 0.24;
      pointer.y += (pointer.ty - pointer.y) * 0.24;

      if (ring) {
        ring.style.transform = `translate3d(${pointer.x - 17}px, ${pointer.y - 17}px, 0)`;
      }

      // Multi-layered vibrant aura spotlight on bright Ice White background
      const aura1 = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, 260);
      aura1.addColorStop(0, "rgba(138, 43, 226, 0.24)");
      aura1.addColorStop(0.45, "rgba(224, 64, 251, 0.13)");
      aura1.addColorStop(1, "rgba(250, 251, 255, 0)");
      ctx.fillStyle = aura1;
      ctx.fillRect(pointer.x - 260, pointer.y - 260, 520, 520);

      const aura2 = ctx.createRadialGradient(pointer.x + 48, pointer.y - 36, 0, pointer.x + 48, pointer.y - 36, 175);
      aura2.addColorStop(0, "rgba(34, 211, 238, 0.18)");
      aura2.addColorStop(1, "rgba(250, 251, 255, 0)");
      ctx.fillStyle = aura2;
      ctx.fillRect(pointer.x - 127, pointer.y - 211, 350, 350);
    }

    // Interactive dot-matrix grid reacting to cursor (batched for zero frame drops)
    const spacing = 56;
    const radius = 185;
    const radiusSq = radius * radius;
    ctx.beginPath();
    ctx.fillStyle = "rgba(138, 43, 226, 0.22)";
    const activeDots = [];

    for (let gx = spacing / 2; gx < w; gx += spacing) {
      for (let gy = spacing / 2; gy < h; gy += spacing) {
        if (pointer.active) {
          const dx = gx - pointer.x;
          const dy = gy - pointer.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < radiusSq) {
            const dist = Math.sqrt(distSq);
            const force = 1 - dist / radius;
            const push = force * 10;
            activeDots.push({
              x: gx + (dx / (dist || 1)) * push,
              y: gy + (dy / (dist || 1)) * push,
              r: 1.8 + force * 3.2,
              a: 0.28 + force * 0.68
            });
            continue;
          }
        }
        ctx.moveTo(gx + 1.5, gy);
        ctx.arc(gx, gy, 1.5, 0, Math.PI * 2);
      }
    }
    ctx.fill();

    for (let i = 0; i < activeDots.length; i++) {
      const d = activeDots[i];
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(138, 43, 226, ${d.a})`;
      ctx.fill();
    }

    // Vibrant comet particles (fast dual-circle glow without shadowBlur)
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.alpha *= 0.94;
      p.size *= 0.975;
      if (p.alpha < 0.03) {
        particles.splice(i, 1);
        continue;
      }
      ctx.globalAlpha = p.alpha * 0.28;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * 2.1, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = p.alpha;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
}
