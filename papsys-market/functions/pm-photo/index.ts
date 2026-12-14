// Papsy's Market Place photo upload. A signed-in user sends a form with {token, file};
// the photo is saved in the public "market-photos" bucket under pm/<user id>/ and its link is returned.
import { createClient } from "npm:@supabase/supabase-js@2";

const BUCKET = "market-photos";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const EXT: Record<string, string> = { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png" };
const MAX = 2 * 1024 * 1024;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "Not found" }, 404);
  try {
    const form = await req.formData();
    const token = String(form.get("token") ?? "");
    const file = form.get("file");
    if (!(file instanceof File)) return json({ error: "No photo sent" }, 400);
    const ext = EXT[file.type];
    if (!ext) return json({ error: "Use a JPG, PNG or WebP photo" }, 400);
    if (file.size > MAX) return json({ error: "That photo is too big" }, 400);
    const { data: me, error } = await db.rpc("pm_me", { p_token: token });
    if (error || !me?.id) return json({ error: "Please sign in again" }, 403);
    // A simple guard against abuse: at most 400 photos per account.
    const { data: list } = await db.storage.from(BUCKET).list(`pm/${me.id}`, { limit: 401 });
    if ((list?.length ?? 0) >= 400) return json({ error: "Photo limit reached. Delete old ads first." }, 400);
    const path = `pm/${me.id}/${crypto.randomUUID().replace(/-/g, "")}.${ext}`;
    const up = await db.storage.from(BUCKET).upload(path, file, { contentType: file.type, cacheControl: "31536000" });
    if (up.error) return json({ error: "Upload failed. Try again." }, 500);
    return json({ url: db.storage.from(BUCKET).getPublicUrl(path).data.publicUrl });
  } catch {
    return json({ error: "Upload failed. Try again." }, 500);
  }
});
