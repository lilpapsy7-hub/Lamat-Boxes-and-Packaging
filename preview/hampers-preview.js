const hPhoto = u => photoUrl(u) || (typeof u === "string" && u.startsWith(`${ONLINE_URL}/storage/v1/object/public/promos/`) ? u : "");
const NEW_BASKET_SIZES = ["Small", "Medium", "Large"];
const CAMERA_ICON = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-2.5h6L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>`;
function extrasSheet() {
  const x = extrasSetting(), inside = x.inside && typeof x.inside === "object" ? x.inside : {};
  const oldItems = (x.hamper?.items || []).filter(i => i && i.name), oldBaskets = hamperBaskets(x), dropped = [];
  const photoBtn = (img, label) => `<label class="xphoto${img ? " has" : ""}" title="${img ? "Change photo" : "Add a photo"}">
      ${img ? `<img src="${esc(img)}" alt="">` : CAMERA_ICON}<span>${img ? "Change" : "Photo"}</span>
      <input type="file" class="f-photo" accept="image/jpeg,image/png,image/webp" aria-label="${esc(label)}"></label>`;
  const itemRow = (it, i) => `<div class="xitem${it.price ? "" : " ask"}" data-i="${i}">
      ${photoBtn(hPhoto(it.image), `Photo for ${it.name || "new item"}`)}
      <div class="xfields"><input class="f-name" maxlength="60" value="${esc(it.name || "")}" placeholder="Item name, like Milo (one tin)" aria-label="Item name">
        <div class="xprice"><span>${CURRENCY}</span><input class="f-price" inputmode="decimal" value="${esc(it.price || "")}" placeholder="Price on call" aria-label="Price"></div></div>
      <button type="button" class="xdel" aria-label="Remove ${esc(it.name || "this item")}">×</button></div>`;
  const basketCard = (b, i) => `<div class="xbasket" data-i="${i}">
      <div class="xbtop">${photoBtn(hPhoto(b.image), `Photo for ${b.name || "new basket"}`)}
        <div class="xfields"><label>Basket name</label><input class="f-name" maxlength="40" value="${esc(b.name || "")}" placeholder="e.g. Round basket"></div>
        <button type="button" class="xdel" aria-label="Remove ${esc(b.name || "this basket")}">×</button></div>
      <div class="xsizes">${(b.sizes || []).map((z, j) => `<div><label>${esc(z.name)}</label><div class="xprice"><span>${CURRENCY}</span><input class="f-size" data-z="${j}" inputmode="decimal" value="${esc(z.price || "")}" placeholder="On call" aria-label="${esc(`${b.name || "Basket"} ${z.name} price`)}"></div></div>`).join("")}</div></div>`;
  const bg = sheet(`<h2>Gifts, hampers and bulk prices</h2>
    <p class="muted" style="margin:0 0 8px">Each basket and item has its photo, name and price. Leave a price empty and the website shows "Price on call".</p>
    <nav class="xjump"><a href="#xs-fees">Fees</a><a href="#xs-baskets">Baskets</a><a href="#xs-items">Hamper items</a>${readyHampers().length ? `<a href="#xs-ready">Ready hampers</a>` : ""}<a href="#xs-bulk">Bulk prices</a></nav>
    <section class="xsec" id="xs-fees"><h3>Gift wrap and packing</h3>
      <div class="xgrid2">
        <div><label class="check"><input type="checkbox" id="g-on" ${x.gift?.on ? "checked" : ""}> Offer gift wrap at checkout</label>
          <label>Gift wrap price</label><div class="xprice"><span>${CURRENCY}</span><input id="g-fee" inputmode="decimal" value="${esc(x.gift?.wrap_fee || "")}"></div></div>
        <div><label class="check"><input type="checkbox" id="h-on" ${x.hamper?.on ? "checked" : ""}> Show "Make your own hamper"</label>
          <label>Packing fee per hamper</label><div class="xprice"><span>${CURRENCY}</span><input id="h-fee" inputmode="decimal" value="${esc(x.hamper?.fee || "")}"></div></div>
      </div>
      <div class="muted xnote">Customers can always add a free message for the card. It shows in the order note.</div></section>
    <section class="xsec" id="xs-baskets"><h3>Hamper baskets <small id="xb-count"></small></h3>
      <div class="muted xnote" style="margin-top:0">Customers pick one of these, in a size, for their hamper.</div>
      <div id="xbaskets">${oldBaskets.map(basketCard).join("")}</div>
      <div id="xboxwords" ${oldBaskets.length ? "hidden" : ""}><label>With no baskets, customers choose a box from the shop: categories containing</label><input id="h-box" value="${esc(x.hamper?.box_words || "")}" placeholder="box"></div>
      <button type="button" class="btn ghost wide" id="xb-add">+ Add a basket</button></section>
    <section class="xsec" id="xs-items"><h3>Things to put inside <small id="xi-count"></small></h3>
      <div class="xtools"><input id="xi-find" type="search" placeholder="Find an item" aria-label="Find an item">
        <label class="check xonly"><input type="checkbox" id="xi-ask"> Only items without a price</label></div>
      <div id="xitems">${oldItems.map(itemRow).join("")}</div>
      <p class="muted xnote" id="xi-none" hidden>No items match.</p>
      <button type="button" class="btn pink wide" id="xi-add">+ Add an item</button>
      ${oldItems.length ? "" : `<button type="button" class="btn ghost wide" id="h-sug" style="margin-top:8px">Fill in suggested items</button>`}
      <div class="muted xnote">Only list things you keep in stock. The builder appears on the website once there is at least one item.</div></section>
    ${readyHampers().length ? `<section class="xsec" id="xs-ready"><h3>Ready-made hampers: what's inside</h3>
      <div class="muted xnote" style="margin-top:0">The website lists these under each hamper. One item per line, like "Milk (3)". Leave empty to show nothing.</div>
      ${readyHampers().map(p => `<label>${esc(p.data.name)}</label><textarea data-in="${esc(p.uid)}" rows="4" placeholder="Towel set\nWine\nCornflakes">${esc((Array.isArray(inside[p.uid]) ? inside[p.uid] : []).join("\n"))}</textarea>`).join("")}</section>` : ""}
    <section class="xsec" id="xs-bulk"><h3>Bulk prices</h3>
      <label class="check"><input type="checkbox" id="b-on" ${x.bulk?.on ? "checked" : ""}> Give a discount per piece on big orders</label>
      <label>For categories containing (empty means everything)</label><input id="b-words" value="${esc(x.bulk?.words || "")}" placeholder="bag, box">
      <label>Discounts, one per line: pieces, then % off</label><textarea id="b-tiers" rows="4" placeholder="50 5\n100 10\n500 15">${esc((x.bulk?.tiers || []).map(t => `${t.min} ${t.off}`).join("\n"))}</textarea>
      <div class="muted xnote">"100 10" means: buy 100 or more of one product (all sizes together) and each piece is 10% cheaper.</div></section>
    <div class="xfoot"><p class="error" id="xerr"></p>
      <div class="row2"><button class="btn ghost" id="cancel">Cancel</button><button class="btn pink" id="ok">Save</button></div></div>`);
  bg.firstElementChild.classList.add("xsheet");
  const $s = q => bg.querySelector(q), err = t => ($s("#xerr").textContent = t);
  bg.querySelectorAll(".xjump a").forEach(a => (a.onclick = e => { e.preventDefault(); $s(a.getAttribute("href")).scrollIntoView({ behavior: "smooth", block: "start" }); }));
  // Photos: a picked file shows at once and is uploaded on Save.
  const wirePhoto = row => {
    const inp = row.querySelector(".f-photo"), box = inp.closest(".xphoto");
    inp.onchange = () => {
      const f = inp.files[0]; if (!f) return;
      if (f.size > 10 * 1024 * 1024) { inp.value = ""; return err("That photo is over 10 MB. Please choose a smaller one."); }
      err(""); row._file = f;
      box.classList.add("has"); box.querySelector("img, svg")?.remove();
      box.insertAdjacentHTML("afterbegin", `<img src="${URL.createObjectURL(f)}" alt="">`); box.querySelector("span").textContent = "Change";
    };
  };
  // Counts and the "find" filter for the items list.
  const refresh = () => {
    const rows = [...bg.querySelectorAll(".xitem")], q = $s("#xi-find").value.trim().toLowerCase(), onlyAsk = $s("#xi-ask").checked;
    let shown = 0;
    for (const r of rows) {
      const ask = !r.querySelector(".f-price").value.trim();
      r.classList.toggle("ask", ask);
      const hide = (q && !r.querySelector(".f-name").value.toLowerCase().includes(q)) || (onlyAsk && !ask);
      r.hidden = hide && !r.classList.contains("fresh"); if (!r.hidden) shown++;
    }
    const open = rows.filter(r => r.classList.contains("ask")).length;
    $s("#xi-count").textContent = `${rows.length} item${rows.length === 1 ? "" : "s"}${open ? ` · ${open} on call` : ""}`;
    $s("#xi-none").hidden = !rows.length || shown > 0;
    const bks = bg.querySelectorAll(".xbasket");
    $s("#xb-count").textContent = bks.length ? `${bks.length} basket${bks.length === 1 ? "" : "s"}` : "";
    $s("#xboxwords").hidden = bks.length > 0;
  };
  const wireItem = row => {
    wirePhoto(row);
    row.querySelector(".f-price").oninput = refresh;
    row.querySelector(".xdel").onclick = () => {
      const it = oldItems[row.dataset.i], name = row.querySelector(".f-name").value.trim();
      if (name && !confirm(`Remove "${name}" from the hamper items?`)) return;
      if (it && it.path) dropped.push(it.path);
      row.remove(); refresh();
    };
  };
  const wireBasket = row => {
    wirePhoto(row);
    row.querySelector(".xdel").onclick = () => {
      const b = oldBaskets[row.dataset.i], name = row.querySelector(".f-name").value.trim();
      if (name && !confirm(`Remove the "${name}"? Customers won't be able to pick it.`)) return;
      if (b && b.path) dropped.push(b.path);
      row.remove(); refresh();
    };
  };
  bg.querySelectorAll(".xitem").forEach(wireItem);
  bg.querySelectorAll(".xbasket").forEach(wireBasket);
  $s("#xi-find").oninput = refresh; $s("#xi-ask").onchange = refresh;
  $s("#xi-add").onclick = () => {
    if (bg.querySelectorAll(".xitem").length >= 60) return err("Please keep the hamper list to 60 items or fewer.");
    $s("#xitems").insertAdjacentHTML("beforeend", itemRow({}, "new"));
    const row = $s("#xitems").lastElementChild; row.classList.add("fresh"); wireItem(row); refresh();
    row.scrollIntoView({ behavior: "smooth", block: "center" }); row.querySelector(".f-name").focus({ preventScroll: true });
  };
  $s("#xb-add").onclick = () => {
    if (bg.querySelectorAll(".xbasket").length >= 8) return err("You can list up to 8 baskets.");
    $s("#xbaskets").insertAdjacentHTML("beforeend", basketCard({ sizes: NEW_BASKET_SIZES.map(name => ({ name, price: "" })) }, "new"));
    const row = $s("#xbaskets").lastElementChild; wireBasket(row); refresh();
    row.scrollIntoView({ behavior: "smooth", block: "center" }); row.querySelector(".f-name").focus({ preventScroll: true });
  };
  if ($s("#h-sug")) $s("#h-sug").onclick = () => {
    for (const line of SUGGESTED_FILLERS) {
      const m = line.match(/^(.*) (\d+)$/);
      $s("#xitems").insertAdjacentHTML("beforeend", itemRow({ name: m[1], price: m[2] }, "new"));
      wireItem($s("#xitems").lastElementChild);
    }
    $s("#h-sug").remove(); refresh();
  };
  refresh();
  $s("#cancel").onclick = () => bg.remove();
  $s("#ok").onclick = async () => {
    err("");
    const price = (v, what) => { v = v.trim().replace(/^(GHS|GH₵|₵)\s*/i, "").replace(/,/g, ""); if (!v) return ""; const c = toCents(v); if (c === null || c < 0n) throw new Error(`Type the price for ${what} as a number, like 40, or leave it empty.`); return fixed(c); };
    const uploads = [];
    let items, baskets, wrapFee, hfee;
    try {
      const wrap = price($s("#g-fee").value, "gift wrap");
      if ($s("#g-on").checked && !wrap) throw new Error("Type the gift wrap price, like 10.");
      wrapFee = wrap || "0.00"; hfee = price($s("#h-fee").value, "the packing fee") || "0.00";
      items = [];
      for (const row of bg.querySelectorAll(".xitem")) {
        const name = row.querySelector(".f-name").value.trim().slice(0, 60), p = row.querySelector(".f-price").value;
        if (!name && !p.trim() && !row._file) continue; // empty new row
        if (!name) throw new Error("Every hamper item needs a name.");
        if (items.some(i => i.name.toLowerCase() === name.toLowerCase())) throw new Error(`"${name}" is listed twice.`);
        const old = oldItems[row.dataset.i] || {};
        const it = { ...old, name, price: price(p, name) };
        items.push(it); if (row._file) uploads.push({ t: it, f: row._file, name });
      }
      if (items.length > 60) throw new Error("Please keep the hamper list to 60 items or fewer.");
      baskets = [];
      for (const row of bg.querySelectorAll(".xbasket")) {
        const name = row.querySelector(".f-name").value.trim().slice(0, 40), old = oldBaskets[row.dataset.i];
        if (!name) throw new Error("Every basket needs a name.");
        if (baskets.some(b => b.name.toLowerCase() === name.toLowerCase())) throw new Error(`There are two baskets called "${name}".`);
        const sizes = (old ? old.sizes : NEW_BASKET_SIZES.map(n => ({ name: n }))).map((z, j) => ({ ...z, price: price(row.querySelector(`[data-z="${j}"]`).value, `${name}, ${z.name}`) }));
        const b = { ...(old || {}), name, image: old?.image || "", sizes };
        if (!b.image && !row._file) throw new Error(`Add a photo for the ${name}, so customers can see it.`);
        baskets.push(b); if (row._file) uploads.push({ t: b, f: row._file, name, basket: true });
      }
    } catch (e) { return err(e.message); }
    const tiers = [];
    for (const raw of $s("#b-tiers").value.split("\n")) {
      const line = raw.trim(); if (!line) continue;
      const m = line.match(/^(\d+)\D+(\d+)\s*%?(?:\s*off)?$/i);
      if (!m || Number(m[1]) < 2 || Number(m[2]) < 1 || Number(m[2]) > 90) return err(`"${line}" should be pieces then % off, like "100 10".`);
      tiers.push({ min: Number(m[1]), off: Number(m[2]) });
    }
    tiers.sort((a, b) => a.min - b.min);
    if ($s("#b-on").checked && !tiers.length) return err("Add at least one bulk discount, like \"100 10\", or untick bulk prices.");
    const ins = {};
    for (const [uid, l] of Object.entries(inside)) if (Array.isArray(l) && l.length && !bg.querySelector(`[data-in="${uid}"]`)) ins[uid] = l; // hampers not shown here keep their list
    for (const t of bg.querySelectorAll("[data-in]")) {
      const l = t.value.split("\n").map(s => s.trim().slice(0, 80)).filter(Boolean);
      if (l.length > 40) return err("Please keep each hamper's list to 40 lines or fewer.");
      if (l.length) ins[t.dataset.in] = l;
    }
    const btn = $s("#ok"); btn.disabled = true;
    try {
      let n = 0;
      for (const u of uploads) {
        btn.textContent = `Uploading photo ${++n} of ${uploads.length}…`;
        const f = await prepImage(u.f, 900);
        const sg = await media("sign", { type: f.type });
        let put;
        try { put = await fetch(sg.upload_url, { method: "PUT", headers: { "Content-Type": f.type, apikey: ONLINE_KEY }, body: f }); }
        catch (e) { throw new Error("The upload stopped. Check your internet and try again."); }
        if (!put.ok) throw new Error(`The photo for ${u.name} didn't upload (${put.status}). Try a smaller photo.`);
        if (u.t.path) dropped.push(u.t.path);
        u.t.image = sg.public_url; u.t.path = sg.path;
      }
    } catch (e) { btn.disabled = false; btn.textContent = "Save"; return err(e.message); }
    const kept = setting("extras", null);
    const value = { ...(kept && typeof kept === "object" ? kept : {}),
      inside: ins,
      gift: { on: $s("#g-on").checked, wrap_fee: wrapFee },
      hamper: { ...(x.hamper || {}), on: $s("#h-on").checked, fee: hfee, box_words: $s("#h-box").value.trim().slice(0, 80) || x.hamper?.box_words || "box", items, ...(baskets.length ? { baskets } : {}) },
      bulk: { on: $s("#b-on").checked, words: $s("#b-words").value.trim().slice(0, 80), tiers },
    };
    if (!baskets.length) delete value.hamper.baskets;
    const rec = { kind: "setting", uid: "extras", updated_at: nowUtc(), device: S.device, data: { value } };
    S.records["setting:extras"] = rec;
    S.outbox.push(rec);
    save();
    for (const path of dropped) media("delete", { path }).catch(() => {});
    bg.remove();
    renderMain(); backgroundSync();
    toast("Saved. The website shows it within a minute.");
  };
}


S.records['setting:extras']={kind:'setting',uid:'extras',data:{value:{"bulk":{"on":false,"tiers":[{"min":100,"off":5}],"words":"box"},"gift":{"on":true,"wrap_fee":"10.00"},"hamper":{"on":true,"fee":"20.00","items":[{"name":"Red wine","price":"150.00"},{"name":"Ferrero Rocher (16 pcs)","price":"120.00"},{"name":"Non-alcoholic wine","price":"90.00"},{"name":"Assorted chocolates","price":"80.00"},{"name":"Teddy bear","price":"80.00"},{"name":"Scented candle","price":"60.00"},{"name":"Biscuits and cookies","price":"50.00"},{"name":"Mug","price":"45.00"},{"name":"Greeting card","price":"15.00"},{"name":"Customized notebook set","price":""},{"name":"Customized notepad","price":""},{"name":"Towel set","price":""},{"name":"Wine","price":""},{"name":"Cornflakes","price":""},{"name":"Ceres juice","price":""},{"name":"Diffuser","price":""},{"name":"Cookies","price":""},{"name":"Biscuits","price":""},{"name":"Tetley tea","price":""},{"name":"Lipton tea","price":""},{"name":"Milk (one)","price":""},{"name":"Mackerel (one tin)","price":""},{"name":"Corned beef (one tin)","price":""},{"name":"Spaghetti","price":""},{"name":"Cooking oil","price":""},{"name":"Milo (one tin)","price":""},{"name":"Sugar (one pack)","price":""},{"name":"Rice (5 kg bag)","price":""},{"name":"Tomato paste (one tin)","price":""},{"name":"Sardines (one tin)","price":""},{"name":"Malt drink (pack of 6)","price":""},{"name":"Christmas fruit cake","price":""},{"name":"Honey (one jar)","price":""},{"name":"Roasted nuts (one jar)","price":""},{"name":"Pringles (one tube)","price":""},{"name":"Body lotion","price":""},{"name":"Christmas ornament set","price":""}],"baskets":[{"name":"Round basket","image":"https://lamatboxesanddecor.com/img/products/basket-round.jpg","sizes":[{"name":"Small","price":""},{"name":"Medium","price":""},{"name":"Large","price":""}]},{"name":"Square basket","image":"https://lamatboxesanddecor.com/img/products/basket-square.jpg","sizes":[{"name":"Small","price":""},{"name":"Medium","price":""},{"name":"Large","price":""}]}],"box_words":"box"},"inside":{"85adfe3f5c994984a6a63490930853f7":["Towel set or customized notepad, your choice","Cornflakes","Wine","Biscuits","Lipton tea","Mackerel (2)","Corned beef (2)","Spaghetti","Cooking oil"],"b6b6ee8ea1e4448b836195dd6567674a":["Customized notebook set","Towel set","Wine","Cornflakes","Ceres juice","Diffuser","Cookies","Tetley tea","Milk (3)"]}}}};S.records['product:8247c28fbd2e4f6484a069f3d8d18313']={kind:'product',uid:'8247c28fbd2e4f6484a069f3d8d18313',data:{name:"Executive Package",category:'Hampers',price:'0'}};S.records['product:380aa4611c96441ba3b601593a3b5846']={kind:'product',uid:'380aa4611c96441ba3b601593a3b5846',data:{name:"Culinary Delight",category:'Hampers',price:'0'}};S.records['product:a5038bfe3fa147f4a5925340117bc792']={kind:'product',uid:'a5038bfe3fa147f4a5925340117bc792',data:{name:"Prestige Body Care Set",category:'Hampers',price:'0'}};S.records['product:85adfe3f5c994984a6a63490930853f7']={kind:'product',uid:'85adfe3f5c994984a6a63490930853f7',data:{name:"Classic Package",category:'Hampers',price:'0'}};S.records['product:b6b6ee8ea1e4448b836195dd6567674a']={kind:'product',uid:'b6b6ee8ea1e4448b836195dd6567674a',data:{name:"Deluxe Package",category:'Hampers',price:'0'}};S.records['product:cecb7fbb7c6448a89df2d411f4058d70']={kind:'product',uid:'cecb7fbb7c6448a89df2d411f4058d70',data:{name:"Grandeur Package",category:'Hampers',price:'0'}};setTimeout(()=>{document.querySelectorAll('.sheet-bg').forEach(e=>e.remove());extrasSheet();},300);
