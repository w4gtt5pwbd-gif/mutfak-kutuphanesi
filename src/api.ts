async function request(url, options={}) {
  const response = await fetch(url, { ...options, headers: { "Content-Type":"application/json", ...(options.headers||{}) } });
  const data = await response.json().catch(()=>({}));
  if (!response.ok) throw new Error(data.error || "İşlem tamamlanamadı.");
  return data;
}
export function getRecipes({search,category,favoritesOnly}={}) {
  const q=new URLSearchParams(); if(search)q.set("search",search); if(category)q.set("category",category); if(favoritesOnly)q.set("favoritesOnly","true");
  return request("/api/recipes?"+q.toString());
}
export function postRecipe(payload) { return request("/api/recipes",{method:"POST",body:JSON.stringify(payload)}); }
export function postImportRecipe(payload) { return request("/api/import",{method:"POST",body:JSON.stringify(payload)}); }
export function getMealPlan({start,end}) { const q=new URLSearchParams({start,end}); return request("/api/meal-plan?"+q.toString()); }
export function postMealPlan(payload) { return request("/api/meal-plan",{method:"POST",body:JSON.stringify(payload)}); }
