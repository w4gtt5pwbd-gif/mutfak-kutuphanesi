import express from "express";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { fetchTranscript } from "youtube-transcript-plus";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({limit:"4mb"}));
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : undefined,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000
});

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS recipes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      title text NOT NULL,
      description text NOT NULL DEFAULT '',
      category text NOT NULL DEFAULT 'Diğer',
      source_url text NOT NULL DEFAULT '',
      source_platform text NOT NULL DEFAULT 'Kişisel',
      media_type text NOT NULL DEFAULT 'Yazılı',
      prep_minutes integer,
      cook_minutes integer,
      servings integer,
      notes text NOT NULL DEFAULT '',
      image_url text NOT NULL DEFAULT '',
      is_favorite boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      tags jsonb NOT NULL DEFAULT '[]'::jsonb
    );
    CREATE TABLE IF NOT EXISTS recipe_ingredients (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      recipe_id uuid NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
      name text NOT NULL,
      amount text NOT NULL DEFAULT '',
      unit text NOT NULL DEFAULT '',
      sort_order integer NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS recipe_steps (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      recipe_id uuid NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
      instruction text NOT NULL,
      sort_order integer NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS meal_plan_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      recipe_id uuid NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
      planned_date date NOT NULL,
      meal_type text NOT NULL DEFAULT 'Akşam',
      notes text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS recipes_created_at_idx ON recipes(created_at DESC);
    CREATE INDEX IF NOT EXISTS recipes_category_idx ON recipes(category);
    CREATE INDEX IF NOT EXISTS recipe_ingredients_recipe_idx ON recipe_ingredients(recipe_id, sort_order);
    CREATE INDEX IF NOT EXISTS recipe_steps_recipe_idx ON recipe_steps(recipe_id, sort_order);
    CREATE INDEX IF NOT EXISTS meal_plan_date_idx ON meal_plan_items(planned_date);
  `);

  const count = Number((await pool.query("SELECT count(*)::int AS n FROM recipes")).rows[0].n);
  // Re-run idempotent seed inserts on startup so any missing rows from the initial import are restored.
  const seedPath = path.join(__dirname,"data","seed.json");
  const seed = JSON.parse(fs.readFileSync(seedPath,"utf8"));
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`
      INSERT INTO recipes (id,title,description,category,source_url,source_platform,media_type,prep_minutes,cook_minutes,servings,notes,image_url,is_favorite,created_at,updated_at,tags)
      SELECT id,title,COALESCE(description,''),COALESCE(category,'Diğer'),COALESCE(source_url,''),COALESCE(source_platform,'Kişisel'),COALESCE(media_type,'Yazılı'),prep_minutes,cook_minutes,servings,COALESCE(notes,''),COALESCE(image_url,''),COALESCE(is_favorite,false),created_at,updated_at,COALESCE(tags,'[]'::jsonb)
      FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,title text,description text,category text,source_url text,source_platform text,media_type text,prep_minutes integer,cook_minutes integer,servings integer,notes text,image_url text,is_favorite boolean,created_at timestamptz,updated_at timestamptz,tags jsonb)
      ON CONFLICT (id) DO NOTHING
    `,[JSON.stringify(seed.recipes)]);
    await client.query(`
      INSERT INTO recipe_ingredients (id,recipe_id,name,amount,unit,sort_order)
      SELECT id,recipe_id,name,COALESCE(amount,''),COALESCE(unit,''),COALESCE(sort_order,0)
      FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,recipe_id uuid,name text,amount text,unit text,sort_order integer)
      ON CONFLICT (id) DO NOTHING
    `,[JSON.stringify(seed.ingredients)]);
    await client.query(`
      INSERT INTO recipe_steps (id,recipe_id,instruction,sort_order)
      SELECT id,recipe_id,instruction,COALESCE(sort_order,0)
      FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,recipe_id uuid,instruction text,sort_order integer)
      ON CONFLICT (id) DO NOTHING
    `,[JSON.stringify(seed.steps)]);
    await client.query(`
      INSERT INTO meal_plan_items (id,recipe_id,planned_date,meal_type,notes,created_at)
      SELECT id,recipe_id,planned_date::date,COALESCE(meal_type,'Akşam'),COALESCE(notes,''),created_at
      FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,recipe_id uuid,planned_date text,meal_type text,notes text,created_at timestamptz)
      ON CONFLICT (id) DO NOTHING
    `,[JSON.stringify(seed.mealPlan)]);
    await client.query("COMMIT");
    const result = await pool.query("SELECT (SELECT count(*) FROM recipes)::int AS recipes,(SELECT count(*) FROM recipe_ingredients)::int AS ingredients,(SELECT count(*) FROM recipe_steps)::int AS steps,(SELECT count(*) FROM meal_plan_items)::int AS meal_plan");
    console.log("Mutfak Kütüphanesi seed imported:",result.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }

  // Apply reviewed ingredient repairs only to recipes that currently have no ingredients.
  const repairPath = path.join(__dirname,"data","ingredient-repairs.json");
  if (fs.existsSync(repairPath)) {
    const repairs = JSON.parse(fs.readFileSync(repairPath,"utf8"));
    for (const repair of repairs) {
      const current = await pool.query("SELECT count(*)::int AS n FROM recipe_ingredients WHERE recipe_id=$1",[repair.recipeId]);
      if (current.rows[0].n > 0) continue;
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (let i=0;i<repair.ingredients.length;i++) {
          const [name,amount,unit] = repair.ingredients[i];
          await client.query("INSERT INTO recipe_ingredients(recipe_id,name,amount,unit,sort_order) VALUES($1,$2,$3,$4,$5)",[repair.recipeId,name,amount,unit,i]);
        }
        if (repair.sourceNote) {
          await client.query("UPDATE recipes SET notes=CASE WHEN notes='' THEN $2 ELSE notes || E'\\n' || $2 END,updated_at=now() WHERE id=$1",[repair.recipeId,repair.sourceNote]);
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally { client.release(); }
    }
  }
  // Reviewed image repair: replace the unrelated generated image for this recipe.
  await pool.query(
    "UPDATE recipes SET image_url=$2,updated_at=now() WHERE id=$1 AND image_url IS DISTINCT FROM $2",
    ["d9469769-5ead-415b-ad14-a15840504eb1","https://cdn.bakedbree.com/uploads/2025/06/a-cheese_crisps-feature-1-500x500.jpeg"]
  );

}

function sourceKey(raw="") {
  if (!raw.trim()) return "";
  try {
    const u=new URL(raw.trim()),host=u.hostname.toLowerCase().replace(/^www\./,""),parts=u.pathname.split("/").filter(Boolean);
    if(host==="youtu.be"||host.endsWith("youtube.com")) {
      const id=host==="youtu.be"?parts[0]:(u.searchParams.get("v")||(["shorts","embed","live"].includes(parts[0]||"")?parts[1]:""));
      if(id)return "youtube:"+id;
    }
    if(host.endsWith("instagram.com"))return "instagram:"+parts.slice(0,2).join("/").toLowerCase();
    u.hash="";u.search="";return u.toString().replace(/\/$/,"");
  } catch { return raw.trim(); }
}
function mapRecipe(r) {
  return {id:r.id,title:r.title,description:r.description,category:r.category,tags:Array.isArray(r.tags)?r.tags:[],imageUrl:r.image_url||"",sourceUrl:r.source_url||"",prepMinutes:r.prep_minutes,cookMinutes:r.cook_minutes,servings:r.servings,sourcePlatform:r.source_platform,mediaType:r.media_type,isFavorite:r.is_favorite,notes:r.notes||"",ingredients:r.ingredients||[],steps:r.steps||[]};
}
app.get("/api/health",async(_req,res)=>{
  try { const q=await pool.query("SELECT (SELECT count(*) FROM recipes)::int AS recipes,(SELECT count(*) FROM recipe_ingredients)::int AS ingredients,(SELECT count(*) FROM recipe_steps)::int AS steps,(SELECT count(*) FROM meal_plan_items)::int AS meal_plan,(SELECT count(*) FROM recipes r WHERE NOT EXISTS (SELECT 1 FROM recipe_ingredients i WHERE i.recipe_id=r.id))::int AS emptyIngredientRecipes"); res.json({ok:true,...q.rows[0]}); }
  catch(e){res.status(503).json({ok:false,error:e.message});}
});
app.get("/api/recipes",async(req,res)=>{
  try {
    const values=[],where=[];
    if(req.query.category && req.query.category!=="Tümü"){values.push(req.query.category);where.push("r.category=$"+values.length);}
    if(req.query.favoritesOnly==="true")where.push("r.is_favorite=true");
    if(req.query.search?.trim()){
      values.push("%"+req.query.search.trim()+"%");const p="$"+values.length;
      where.push(`(r.title ILIKE ${p} OR r.description ILIKE ${p} OR r.category ILIKE ${p} OR r.source_platform ILIKE ${p} OR r.source_url ILIKE ${p} OR EXISTS (SELECT 1 FROM recipe_ingredients ri WHERE ri.recipe_id=r.id AND ri.name ILIKE ${p}))`);
    }
    const sql=`
      SELECT r.*,
      COALESCE((SELECT json_agg(json_build_object('name',i.name,'amount',i.amount,'unit',i.unit) ORDER BY i.sort_order) FROM recipe_ingredients i WHERE i.recipe_id=r.id),'[]'::json) AS ingredients,
      COALESCE((SELECT json_agg(json_build_object('instruction',s.instruction) ORDER BY s.sort_order) FROM recipe_steps s WHERE s.recipe_id=r.id),'[]'::json) AS steps
      FROM recipes r ${where.length?"WHERE "+where.join(" AND "):""}
      ORDER BY r.created_at DESC LIMIT 500
    `;
    const result=await pool.query(sql,values);
    res.json({recipes:result.rows.map(mapRecipe)});
  } catch(e){res.status(500).json({error:e.message||"Tarifler yüklenemedi."});}
});
app.post("/api/recipes",async(req,res)=>{
  const input=req.body||{},action=input.action||"create";
  const client=await pool.connect();
  try {
    if(action==="delete"){
      await client.query("DELETE FROM recipes WHERE id=$1",[input.id]);
      return res.json({ok:true});
    }
    if(action==="favorite"){
      const r=await client.query("UPDATE recipes SET is_favorite=$2,updated_at=now() WHERE id=$1 RETURNING id",[input.id,!!input.isFavorite]);
      if(!r.rowCount)return res.status(404).json({error:"Tarif bulunamadı."});
      return res.json({ok:true,id:input.id});
    }
    await client.query("BEGIN");
    if(action==="update"){
      const r=await client.query(`UPDATE recipes SET title=$2,description=$3,category=$4,tags=$5::jsonb,image_url=$6,source_url=$7,source_platform=$8,media_type=$9,prep_minutes=$10,cook_minutes=$11,servings=$12,notes=$13,updated_at=now() WHERE id=$1 RETURNING id`,[input.id,input.title,input.description||"",input.category||"Diğer",JSON.stringify(input.tags||[]),input.imageUrl||"",input.sourceUrl||"",input.sourcePlatform||"Kişisel",input.mediaType||"Yazılı",input.prepMinutes??null,input.cookMinutes??null,input.servings??null,input.notes||""]);
      if(!r.rowCount)throw new Error("Tarif bulunamadı.");
      if(Array.isArray(input.ingredients)){
        await client.query("DELETE FROM recipe_ingredients WHERE recipe_id=$1",[input.id]);
        for(let i=0;i<input.ingredients.length;i++){const x=input.ingredients[i];await client.query("INSERT INTO recipe_ingredients(recipe_id,name,amount,unit,sort_order) VALUES($1,$2,$3,$4,$5)",[input.id,x.name,x.amount||"",x.unit||"",i]);}
      }
      if(Array.isArray(input.steps)){
        await client.query("DELETE FROM recipe_steps WHERE recipe_id=$1",[input.id]);
        for(let i=0;i<input.steps.length;i++){const x=input.steps[i];await client.query("INSERT INTO recipe_steps(recipe_id,instruction,sort_order) VALUES($1,$2,$3)",[input.id,x.instruction,i]);}
      }
      await client.query("COMMIT");return res.json({ok:true,id:input.id});
    }
    const key=sourceKey(input.sourceUrl||"");
    if(key){
      const existing=await client.query("SELECT id,source_url FROM recipes WHERE source_url<>''");
      const duplicate=existing.rows.find(r=>sourceKey(r.source_url)===key);
      if(duplicate){await client.query("ROLLBACK");return res.json({ok:true,id:duplicate.id,duplicate:true});}
    }
    const created=await client.query(`INSERT INTO recipes(title,description,category,tags,image_url,source_url,source_platform,media_type,prep_minutes,cook_minutes,servings,notes)
      VALUES($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,[input.title,input.description||"",input.category||"Diğer",JSON.stringify(input.tags||[]),input.imageUrl||"",input.sourceUrl||"",input.sourcePlatform||"Kişisel",input.mediaType||"Yazılı",input.prepMinutes??null,input.cookMinutes??null,input.servings??null,input.notes||""]);
    const id=created.rows[0].id;
    for(let i=0;i<(input.ingredients||[]).length;i++){const x=input.ingredients[i];await client.query("INSERT INTO recipe_ingredients(recipe_id,name,amount,unit,sort_order) VALUES($1,$2,$3,$4,$5)",[id,x.name,x.amount||"",x.unit||"",i]);}
    for(let i=0;i<(input.steps||[]).length;i++){const x=input.steps[i];await client.query("INSERT INTO recipe_steps(recipe_id,instruction,sort_order) VALUES($1,$2,$3)",[id,x.instruction,i]);}
    await client.query("COMMIT");return res.json({ok:true,id,duplicate:false});
  } catch(e){try{await client.query("ROLLBACK");}catch{}res.status(400).json({error:e.message||"Tarif kaydedilemedi."});}
  finally{client.release();}
});
app.get("/api/meal-plan",async(req,res)=>{
  try{
    const start=req.query.start||"2000-01-01",end=req.query.end||"2100-01-01";
    const q=await pool.query(`
      SELECT m.id,m.recipe_id,m.planned_date,m.meal_type,r.title,
      COALESCE((SELECT json_agg(json_build_object('name',i.name,'amount',i.amount,'unit',i.unit) ORDER BY i.sort_order) FROM recipe_ingredients i WHERE i.recipe_id=r.id),'[]'::json) ingredients
      FROM meal_plan_items m JOIN recipes r ON r.id=m.recipe_id
      WHERE m.planned_date BETWEEN $1::date AND $2::date ORDER BY m.planned_date,m.meal_type
    `,[start,end]);
    res.json({items:q.rows.map(x=>({id:x.id,recipeId:x.recipe_id,plannedDate:String(x.planned_date).slice(0,10),mealType:x.meal_type,title:x.title,ingredients:x.ingredients||[]}))});
  }catch(e){res.status(500).json({error:e.message||"Menü yüklenemedi."});}
});
app.post("/api/meal-plan",async(req,res)=>{
  try{
    const x=req.body||{};
    if(x.action==="remove")await pool.query("DELETE FROM meal_plan_items WHERE id=$1",[x.id]);
    else await pool.query("INSERT INTO meal_plan_items(recipe_id,planned_date,meal_type) VALUES($1,$2::date,$3)",[x.recipeId,x.plannedDate,x.mealType||"Akşam"]);
    res.json({ok:true});
  }catch(e){res.status(400).json({error:e.message||"Menü güncellenemedi."});}
});
function decodeHtml(s=""){return s.replace(/&amp;/g,"&").replace(/&#x27;|&#39;/g,"'").replace(/&quot;/g,'"').replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi,(_,n)=>String.fromCodePoint(parseInt(n,16)));}
function meta(html,key){const tags=html.match(/<meta\b[^>]*>/gi)||[];for(const tag of tags){const name=tag.match(/(?:property|name)=["']([^"']+)["']/i)?.[1];if(name===key)return decodeHtml(tag.match(/content=["']([^"']*)["']/i)?.[1]||"");}return "";}
function cleanCaptionXml(xml=""){return [...xml.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gi)].map(m=>decodeHtml(m[1].replace(/<[^>]+>/g," "))).join(" ").replace(/\s+/g," ").trim();}
async function getYouTubeTranscript(id){
  const attempts = ["tr", "tr-TR", undefined];
  for (const lang of attempts) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 18000);
      try {
        const segments = await fetchTranscript(id, {
          ...(lang ? { lang } : {}),
          retries: 1,
          retryDelay: 700,
          signal: controller.signal,
          userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/122 Safari/537.36"
        });
        const text = (Array.isArray(segments) ? segments : segments?.segments || [])
          .map(x => String(x.text || "").trim()).filter(Boolean).join(" ").replace(/\\s+/g," ").trim();
        if (text.length > 20) return text;
      } finally { clearTimeout(timer); }
    } catch (error) {
      console.warn("YouTube transcript library ("+(lang||"auto")+ "):", error.message);
    }
  }
  return "";
}
async function getYouTubeContent(id){
  const watchUrl="https://www.youtube.com/watch?v="+id;
  const r=await fetch(watchUrl,{signal:AbortSignal.timeout(12000),headers:{"User-Agent":"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/122 Safari/537.36","Accept-Language":"tr-TR,tr;q=0.9,en;q=0.8"}});
  if(!r.ok)throw new Error("YouTube sayfasına erişilemedi ("+r.status+").");
  const html=await r.text();
  const raw=html.match(/ytInitialPlayerResponse\s*=\s*(\{[\s\S]*?\})\s*;\s*(?:var\s|<\/script)/)?.[1];
  let player={};try{player=raw?JSON.parse(raw):{};}catch{}
  const details=player.videoDetails||{};
  const captionTracks=player.captions?.playerCaptionsTracklistRenderer?.captionTracks||[];
  const track=captionTracks.find(x=>/^tr(?:-|$)/i.test(x.languageCode||""))||captionTracks.find(x=>x.kind!=="asr")||captionTracks[0];
  let transcript="";
  if(track?.baseUrl){
    try{const cr=await fetch(track.baseUrl,{signal:AbortSignal.timeout(10000),headers:{"User-Agent":"Mozilla/5.0"}});if(cr.ok)transcript=cleanCaptionXml(await cr.text());}catch{}
  }
  return {title:details.title||"",description:details.shortDescription||"",transcript,author:details.author||""};
}
function parseRecipeText(text){
  const lines=text.replace(/\r/g,"").split(/\n|(?<=[.!?])\s+(?=[A-ZÇĞİÖŞÜ0-9])/).map(x=>x.replace(/^[\s•\-–—*]+/,"").trim()).filter(x=>x.length>2);
  const ingredientLines=lines.filter(x=>x.length<150&&(/^\d+(?:[.,/]\d+)?\s*(?:g|gr|kg|ml|l|adet|tane|diş|paket|kaşık|bardak|su bardağı|çay bardağı|yemek kaşığı|tatlı kaşığı)/i.test(x)||/^(bir|yarım|çeyrek|birkaç)\s+(?:adet|tutam|diş|su bardağı|yemek kaşığı|çay kaşığı|paket)/i.test(x)));
  const ingredients=ingredientLines.map(line=>{const m=line.match(/^((?:\d+(?:[.,/]\d+)?|yarım|çeyrek|birkaç|bir)\s*(?:adet|tane|diş|paket|kutu|su bardağı|çay bardağı|yemek kaşığı|tatlı kaşığı|çay kaşığı|bardak|gram|gr|kg|ml|litre|demet|tutam)?)\s+(.+)$/i);return m?{amount:m[1],unit:"",name:m[2].replace(/[.,;:]+$/,"")}:{amount:"",unit:"",name:line};}).filter(x=>x.name);
  const stepLines=lines.filter(x=>x.length>18&&/(ekle|karıştır|doğra|koy|pişir|haşla|kavur|beklet|ısıt|çırp|süz|servis|üzerine|ardından|sonra|fırın|dök|hazırla|yoğur|açın|alın|katın|çevir)/i.test(x)&&!ingredientLines.includes(x));
  const steps=stepLines.slice(0,18).map(instruction=>({instruction}));
  return {ingredients:ingredients.slice(0,35),steps};
}
app.post("/api/import",async(req,res)=>{
  const url=String(req.body?.url||"").trim();
  if(!/^https?:\/\//i.test(url))return res.status(400).json({error:"Geçerli bir bağlantı gir."});
  let title="",description="",imageUrl="",platform="Web",youtubeId="",transcript="";
  if(/youtube\.com|youtu\.be/i.test(url))platform="YouTube";
  else if(/instagram\.com/i.test(url))platform="Instagram";
  else if(/tiktok\.com/i.test(url))platform="TikTok";
  if(platform==="YouTube"){
    try{const u=new URL(url),host=u.hostname.toLowerCase().replace(/^www\./,""),parts=u.pathname.split("/").filter(Boolean);youtubeId=host==="youtu.be"?parts[0]:(u.searchParams.get("v")||(["shorts","embed","live"].includes(parts[0]||"")?parts[1]:""));if(youtubeId&&!/^[A-Za-z0-9_-]{11}$/.test(youtubeId))youtubeId="";}catch{}
    if(youtubeId){
      try {
        transcript = await getYouTubeTranscript(youtubeId);
      } catch (e) { console.warn("YouTube transcript extraction:",e.message); }
      try {
        const content = await getYouTubeContent(youtubeId);
        title = content.title;
        description = content.description || "";
        transcript = transcript || content.transcript || "";
      } catch (e) { console.warn("YouTube metadata extraction:",e.message); }
      try{const canonical="https://www.youtube.com/watch?v="+youtubeId;const r=await fetch("https://www.youtube.com/oembed?url="+encodeURIComponent(canonical)+"&format=json",{signal:AbortSignal.timeout(7000),headers:{"User-Agent":"Mozilla/5.0"}});if(r.ok){const d=await r.json();title=title||d.title||"";imageUrl=d.thumbnail_url||"";}}catch{}
      if(!imageUrl)imageUrl="https://i.ytimg.com/vi/"+youtubeId+"/hqdefault.jpg";
    }
  }else{
    let endpoint="";
    if(platform==="TikTok")endpoint="https://www.tiktok.com/oembed?url="+encodeURIComponent(url);
    if(endpoint){try{const r=await fetch(endpoint,{signal:AbortSignal.timeout(9000),headers:{"User-Agent":"Mozilla/5.0"}});if(r.ok){const d=await r.json();title=d.title||"";imageUrl=d.thumbnail_url||"";description=d.author_name?("Kaynak: "+d.author_name):"";}}catch{}}
    if(platform==="Instagram"||!title||!imageUrl){try{const r=await fetch(url,{signal:AbortSignal.timeout(7000),headers:{"User-Agent":"Mozilla/5.0 (compatible; RecipeArchive/1.0)","Accept":"text/html"}});if(r.ok){const html=await r.text();title=title||meta(html,"og:title")||meta(html,"twitter:title");description=description||meta(html,"og:description")||meta(html,"description");imageUrl=imageUrl||meta(html,"og:image")||meta(html,"twitter:image");}}catch{}}
  }
  const sourceText=[description,transcript].filter(Boolean).join("\n");
  const parsed=platform==="YouTube"?parseRecipeText(sourceText):{ingredients:[],steps:[]};
  if(!title){try{const u=new URL(url),id=u.pathname.split("/").filter(Boolean).pop();title=platform==="Instagram"?"Instagram tarifi":platform==="YouTube"?"YouTube tarifi · "+(youtubeId||id||"video"):platform==="TikTok"?"TikTok tarifi":decodeURIComponent(id||u.hostname).replace(/[-_]/g," ");}catch{title="Kaydedilen tarif";}}
  const usableDescription=description||(transcript?transcript.slice(0,1500):"");
  res.json({title,description:usableDescription.slice(0,1500),category:"Diğer",tags:[],imageUrl,sourceUrl:url,mediaType:"Video",ingredients:parsed.ingredients,steps:parsed.steps,sourcePlatform:platform,transcriptAvailable:!!transcript,extractionNote:transcript?"YouTube altyazısı/açıklaması tarandı.":"Bu videoda erişilebilir altyazı bulunamadı; açıklama alanı kontrol edildi."});
});

app.use(express.static(path.join(__dirname,"dist"),{maxAge:"1h"}));
app.get("*",(req,res)=>res.sendFile(path.join(__dirname,"dist","index.html")));
const port=Number(process.env.PORT||3000);
initDatabase().then(()=>app.listen(port,"0.0.0.0",()=>console.log("Mutfak Kütüphanesi running on",port))).catch(error=>{console.error("Database startup failed",error);process.exit(1);});
