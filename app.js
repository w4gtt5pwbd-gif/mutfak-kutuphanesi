import { createClient } from "https://esm.sh/@supabase/supabase-js@2.121.0";

const SUPABASE_URL = "https://uifcfvfowzhegpdrodxv.supabase.co";
const SUPABASE_KEY = "sb_publishable_g7GI3Abm7_v0W3a4CHYa8g_rtil5iRB";
const OWNER_EMAIL = "baskahesabi1010@gmail.com";
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

const $ = (id) => document.getElementById(id);
const auth = $("auth"), library = $("library");
let allRecipes = [];

function notice(id, text, error=false) {
  const el = $(id); el.textContent = text; el.classList.toggle("error", error);
}
function videoThumbnail(url) {
  try {
    const u = new URL(url);
    let id = u.searchParams.get("v");
    if (!id && (u.hostname.includes("youtu.be") || u.pathname.includes("/shorts/") || u.pathname.includes("/embed/"))) {
      id = u.pathname.split("/").filter(Boolean).pop();
    }
    return id ? "https://img.youtube.com/vi/" + id + "/hqdefault.jpg" : "";
  } catch { return ""; }
}
function platform(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    if (h.includes("youtube") || h.includes("youtu.be")) return "youtube";
    if (h.includes("instagram")) return "instagram";
    if (h.includes("t.me") || h.includes("telegram")) return "telegram";
  } catch {}
  return "other";
}
function safeImage(url) {
  return typeof url === "string" && /^https?:\/\//i.test(url);
}
function render() {
  const query = $("search").value.trim().toLocaleLowerCase("tr");
  const category = $("category").value;
  const rows = allRecipes.filter(r => {
    const hay = [r.title,r.description,r.category,...(Array.isArray(r.tags)?r.tags:[])].join(" ").toLocaleLowerCase("tr");
    return (!query || hay.includes(query)) && (!category || r.category === category);
  });
  $("recipe-count").textContent = allRecipes.length + " tarif";
  $("recipes").innerHTML = rows.map(r => {
    const img = safeImage(r.image_url) ? '<img loading="lazy" src="' + esc(r.image_url) + '" alt="' + esc(r.title) + '">' : '<div class="recipe-placeholder">🍲</div>';
    return '<article class="recipe-card">' + img + '<div class="recipe-body"><h3>' + esc(r.title) + '</h3><div class="meta">' + esc(r.category || "Diğer") + '</div><div class="card-actions"><button data-detail="' + r.id + '">Tarifi aç</button><button class="menu" data-menu="' + r.id + '">Menüye ekle</button></div></div></article>';
  }).join("");
  if (!rows.length) $("recipes").innerHTML = '<p class="message">Bu aramada tarif bulunamadı.</p>';
}
function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
async function loadRecipes() {
  notice("status","Tarifler yükleniyor…");
  const { data, error } = await supabase.from("recipes").select("*").order("created_at",{ascending:false});
  if (error) { notice("status","Tarifler yüklenemedi: " + error.message,true); return; }
  allRecipes = data || []; notice("status",""); render();
}
async function refreshSession() {
  const { data:{session} } = await supabase.auth.getSession();
  showSession(session);
}
function showSession(session) {
  auth.classList.toggle("hidden",!!session);
  library.classList.toggle("hidden",!session);
  $("signout").classList.toggle("hidden",!session);
  if (session) loadRecipes();
}
$("email-login").addEventListener("click", async () => {
  notice("auth-message","Giriş bağlantısı gönderiliyor…");
  const { error } = await supabase.auth.signInWithOtp({
    email: OWNER_EMAIL,
    options: {
      shouldCreateUser: true,
      emailRedirectTo: location.href.split("#")[0]
    }
  });
  if (error) notice("auth-message","Bağlantı gönderilemedi: " + error.message,true);
  else notice("auth-message",OWNER_EMAIL + " adresine giriş bağlantısı gönderildi. Gelen kutunu kontrol et.");
});
$("signout").addEventListener("click", async () => { await supabase.auth.signOut(); showSession(null); });
supabase.auth.onAuthStateChange((_event,session) => showSession(session));
$("search").addEventListener("input",render);
$("category").addEventListener("change",render);
$("add-open").addEventListener("click",()=>$("add-dialog").showModal());
$("add-close").addEventListener("click",()=>$("add-dialog").close());
$("recipe-url").addEventListener("change",() => {
  const url = $("recipe-url").value.trim();
  if (!$("recipe-title").value.trim() && url) {
    try { $("recipe-title").value = new URL(url).hostname.replace(/^www\./,"") + " tarifi"; } catch {}
  }
  if (!$("recipe-image").value.trim()) $("recipe-image").value = videoThumbnail(url);
});
$("add-form").addEventListener("submit",async e => {
  e.preventDefault();
  const url = $("recipe-url").value.trim();
  const title = $("recipe-title").value.trim();
  const platformName = platform(url);
  const image = $("recipe-image").value.trim() || videoThumbnail(url);
  notice("add-message","Kaydediliyor…");
  const payload = {
    title, description:"", category:$("recipe-category").value,
    source_url:url, source_platform:platformName, media_type:"video",
    prep_minutes:null,cook_minutes:null,servings:null,
    notes:$("recipe-notes").value.trim(), image_url:image,
    is_favorite:false, tags:[]
  };
  const {error} = await supabase.from("recipes").insert(payload);
  if (error) { notice("add-message","Kaydedilemedi: " + error.message,true); return; }
  $("add-form").reset(); $("add-dialog").close(); await loadRecipes();
});
$("recipes").addEventListener("click",async e => {
  const detail = e.target.closest("[data-detail]");
  const menu = e.target.closest("[data-menu]");
  if (detail) {
    const r = allRecipes.find(x=>x.id===detail.dataset.detail);
    if (!r) return;
    const {data:ingredients} = await supabase.from("recipe_ingredients").select("*").eq("recipe_id",r.id).order("sort_order");
    const {data:steps} = await supabase.from("recipe_steps").select("*").eq("recipe_id",r.id).order("sort_order");
    $("detail-content").innerHTML = '<div class="detail-wrap"><button class="close" id="detail-close">×</button><h2>'+esc(r.title)+'</h2>'+(safeImage(r.image_url)?'<img src="'+esc(r.image_url)+'" alt="">':'')+'<p>'+esc(r.description)+'</p><h3>Malzemeler</h3><ul>'+(ingredients||[]).map(i=>'<li>'+esc([i.amount,i.unit,i.name].filter(Boolean).join(" "))+'</li>').join("")+'</ul><h3>Hazırlanışı</h3><ol>'+(steps||[]).map(s=>'<li>'+esc(s.instruction)+'</li>').join("")+'</ol><p><a href="'+esc(r.source_url)+'" target="_blank" rel="noopener">Kaynak bağlantısını aç</a></p></div>';
    $("detail-dialog").showModal();
    $("detail-close").addEventListener("click",()=>$("detail-dialog").close(),{once:true});
  }
  if (menu) {
    const r = allRecipes.find(x=>x.id===menu.dataset.menu);
    if (!r) return;
    const date = new Date().toLocaleDateString("en-CA");
    const {error} = await supabase.from("meal_plan_items").insert({recipe_id:r.id,planned_date:date,meal_type:"Akşam",notes:""});
    if (error) alert("Menüye eklenemedi: " + error.message);
    else { menu.textContent="Menüye eklendi ✓"; setTimeout(()=>menu.textContent="Menüye ekle",1600); }
  }
});
refreshSession();
if ("serviceWorker" in navigator) window.addEventListener("load",()=>navigator.serviceWorker.register("./sw.js").catch(()=>{}));