// Tiny in-memory stand-in for the parts of supabase-js that shop-orders reviews use ("data->>key" columns too).
export const tables: Record<string, any[]> = {};
const col = (r: any, c: string) => { const p = c.split(/->>?/); return p.length > 1 ? (p.reduce((o: any, k) => o?.[k], r) ?? null) : r[c]; };
class Q {
  filters: ((r: any) => boolean)[] = [];
  op = "select"; payload: any = null; head = false; countMode = false; returning = false;
  constructor(public t: string) { tables[t] ??= []; }
  select(_c?: string, o?: any) { if (this.op === "select") { this.head = !!o?.head; this.countMode = !!o?.count; } else this.returning = true; return this; }
  insert(p: any) { this.op = "insert"; this.payload = p; return this; }
  update(p: any) { this.op = "update"; this.payload = p; return this; }
  conflict = ""; ignoreDup = false;
  upsert(p: any, o?: any) { this.op = "upsert"; this.payload = p; this.conflict = o?.onConflict ?? ""; this.ignoreDup = !!o?.ignoreDuplicates; return this; }
  delete() { this.op = "delete"; return this; }
  eq(c: string, v: any) { this.filters.push(r => col(r, c) === v); return this; }
  in(c: string, v: any[]) { this.filters.push(r => v.includes(col(r, c))); return this; }
  neq(c: string, v: any) { this.filters.push(r => r[c] !== v); return this; }
  gt(c: string, v: any) { this.filters.push(r => r[c] > v); return this; }
  lt(c: string, v: any) { this.filters.push(r => r[c] < v); return this; }
  is(c: string, v: any) { this.filters.push(r => (r[c] ?? null) === v); return this; }
  match(r: any) { return this.filters.every(f => f(r)); }
  run(single = false) {
    const rows = tables[this.t];
    const now = new Date().toISOString();
    if (this.op === "insert") {
      const r = { created_at: now, at: now, tries: 0, used_at: null, ...this.payload };
      if (this.t === "signin_codes" || this.t === "sessions") {
        if (rows.some(x => x.token_hash === r.token_hash)) return { error: { message: "dup" } };
      }
      rows.push(r); return { data: null, error: null };
    }
    if (this.op === "upsert" && this.conflict) { // upsert(..., {onConflict: "a,b", ignoreDuplicates})
      const keys = this.conflict.split(",");
      const i = rows.findIndex(x => keys.every(k => x[k] === this.payload[k]));
      if (i >= 0) { if (!this.ignoreDup) rows[i] = { ...rows[i], ...this.payload }; } else rows.push({ ...this.payload });
      return { data: null, error: null };
    }
    if (this.op === "upsert") {
      const i = rows.findIndex(x => x.id === this.payload.id);
      if (i >= 0) rows[i] = { ...rows[i], ...this.payload }; else rows.push({ ...this.payload });
      return { data: null, error: null };
    }
    const hit = rows.filter(r => this.match(r));
    if (this.op === "update") { hit.forEach(r => Object.assign(r, this.payload)); return { data: this.returning ? (single ? (hit[0] ? { ...hit[0] } : null) : hit.map(r => ({ ...r }))) : null, error: null }; }
    if (this.op === "delete") { tables[this.t] = rows.filter(r => !this.match(r)); return { data: null, error: null }; }
    if (this.head) return { count: hit.length, data: null, error: null };
    if (single) return { data: hit[0] ? { ...hit[0] } : null, error: null };
    return { data: hit.map(r => ({ ...r })), error: null };
  }
  maybeSingle() { return Promise.resolve(this.run(true)); }
  then(ok: any, no: any) { return Promise.resolve(this.run()).then(ok, no); }
}
export const rpcs: Record<string, any> = {};
export const files: Record<string, { bytes: Uint8Array; type: string }> = {};
const storage = { from: (b: string) => ({
  upload: (f: string, bytes: Uint8Array, o: any) => { const k = `${b}/${f}`; if (files[k]) return Promise.resolve({ error: { message: "exists" } }); files[k] = { bytes, type: o?.contentType }; return Promise.resolve({ data: { path: f }, error: null }); },
  createSignedUrl: (f: string, s: number) => Promise.resolve(files[`${b}/${f}`] ? { data: { signedUrl: `http://x/signed/${b}/${f}?s=${s}` }, error: null } : { data: null, error: { message: "nf" } }),
}) };
export function createClient() { return { from: (t: string) => new Q(t), rpc: (n: string) => Promise.resolve({ data: rpcs[n], error: null }), storage }; }
