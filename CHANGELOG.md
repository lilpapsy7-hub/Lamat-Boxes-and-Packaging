# Changes

## 0.6.1
- **Automatic daily backup.** Once a day Shop Sales copies all your sales, products, staff and settings into a
  **Backups** folder next to the shop's data (`shop-2026-12-09.db` and so on) and keeps the last 14 days. In
  Settings, **Open backups folder** shows them. To restore one, close Shop Sales, copy the backup over `shop.db`
  and rename it `shop.db`. For a copy off the PC, drag the Backups folder into OneDrive or Google Drive now and then.

## 0.6.0
- **Sign in with a fingerprint or face**: Windows Hello on Windows, Touch ID on a Mac. In Settings, Staff, the
  owner selects a person and clicks **Fingerprint on/off**. That person touches the reader once to check it
  works. From then on they pick their name on the sign-in page and click **Sign in with Windows Hello** (or
  Touch ID). Their PIN still works too.
- It is switched on per PC, because fingers are set up on each computer. Windows and Mac can't tell whose
  finger it is, so anyone whose finger is set up on that computer can sign in under a name that has it on.
- When the owner signs in by fingerprint, owner changes reach the other PCs and the website after the
  owner signs in once with the PIN.

## 0.5.2
- **Signs out by itself after 5 minutes without use.** If nobody types, clicks or moves the mouse for
  5 minutes, Shop Sales closes any open windows and goes back to the sign-in page, so the next person
  has to enter their own PIN. Anything not yet paid for in the cart is cleared.

## 0.5.1
- The sign-in page no longer writes "Lamat Boxes and Decor" twice. The logo shows the name, with "Welcome back"
  under it.

## 0.5.0
- **Setups tab** (owner): all your decor and picnic setups in one list, like Products. Add a setup, change its
  name, group (Picnic or Decor), price, booking fee and description, hide it from the website, or delete it.
  Changes reach the website and the phone app with the next sync.
- **Setup photos**: pick a picture for each setup. It is uploaded once and shows on the website and in the app.
- **A classier look**: rounded buttons and boxes, cleaner white tabs with the open tab in purple, softer table
  headings, a thin gold line under the header, and matching OK and Cancel buttons in every small window.

## 0.4.1
- **Fix: some Windows PCs said "couldn't reach GitHub" or "no internet" while the internet worked.** Windows
  only gives programs the security certificates it has already downloaded, and a PC that hadn't visited sites
  using the same certificates couldn't make secure connections. Shop Sales now carries its own up-to-date
  certificate list as well, like the Mac app.
- Clearer connection messages: a wrong date or time on the PC, a slow connection, or a firewall or antivirus
  blocking Shop Sales are each named, instead of "no internet".

## 0.4.0
- **Bookings for decor and picnic setups**, shared with the website and the phone app. The new Bookings tab
  lists upcoming bookings with the day, time, setup, customer and what they've paid. Click one to see the
  full details (place, landmark, a Google Maps link, guests, note), then take the booking fee, take the balance,
  confirm, mark it done or cancel it.
- **+ New booking** takes a booking in the shop: pick the setup, the day and time, the customer's details,
  and take the booking fee straight away if they're paying now.
- Booking fees and balances are saved as sales, so they show in reports and the daily close with how they were
  paid. They aren't taxed, and they don't count as best-selling products.
- A card pops up when a booking comes in from the website, and the tab shows how many are new.
- **Setups and prices** (owner): add or change setups, their price ("from" prices too), booking fee,
  description, and hide ones you're not offering. Changes show on the website.

## 0.3.2
- **Copyright notice:** "© 2026 Lamat Boxes and Decor. All rights reserved." on the sign-in screen and in
  Settings, in the Windows .exe's file details (right-click > Properties > Details) and in the Mac app's
  Get Info.

## 0.3.1
- **New product cards on Sell.** Each product's photo fills the top of its card, edge to edge, with the name and
  price underneath, rounded corners and a soft shadow. Products without a photo show their initials on a soft
  lilac tile. Stock shows as a small badge on the photo ("4 left", "Sold out"), and the card lights up pink
  under the pointer.

## 0.3.0
- **Stock counts.** Type how many of a product are on the shelf (Products, "In stock"). Every sale on any PC or
  phone takes it down, and undoing a sale puts it back. Sell shows "4 left" or "Sold out" on each product, and
  "Stock arrived…" adds a delivery to the count. Products you don't count stay as before.
- **Low-stock alerts.** A "Low stock" button in the top bar lists everything at or below the warning level
  (5 unless you change it in Settings), and a card pops up when a sale takes something low or sells it out.
- **Print receipts.** Every receipt has a Print button, and a PC can print one after every sale by itself.
  Pick the printer type (58 mm, 80 mm or A4) and a thank-you message in Settings.
- **Discounts and price changes.** On Sell, "Discount…" takes 10% or GHS 20 off the cart (before tax, never off
  delivery), and "Change price…" changes one item's price for this sale. Receipts show both. The owner can stop
  staff doing this in Settings.
- **Customers who owe.** "Customer will pay later" sells on credit: type their name and phone, and anything they
  pay now. The new Customers who owe tab shows what each customer still owes, their history, and records
  payments (with a printable payment slip). Reports show money owed, debts repaid and discounts.
- **More room for products on Sell.** The cart is a compact column on the right, and wide screens fit more
  products in each row.
- Updates now come from the shop's renamed GitHub page.

## 0.2.3
- **New order details card** in Website orders: the order number and time on a purple band, then the customer
  and phone, pickup or delivery with the address, whether it's paid, the items and the total.
- **Mac dark mode:** text boxes no longer turn white text on a white background (order details, receipts).
- The Website orders columns share out the space evenly on big screens.

## 0.2.2
- **Mac: joining the shop and syncing now work.** The Mac app couldn't check the online shop's security
  certificate, so every connection failed and it wrongly said "No internet connection". It now uses its own
  certificate list. Each new version is tested on a Mac build machine with the machine's own certificates hidden.
- When a secure connection fails, the app says so instead of "No internet connection".

## 0.2.1
- **Shop Sales for Mac**, for Macs with an Apple chip (M1 to M4) and Intel Macs. It works like the Windows app,
  shares sales with the PCs and phones, and updates itself the same way.

## 0.2.0 (security)
- **Each PC has its own secret key.** The first time it syncs, a PC swaps the old shared sync code for its own key,
  by itself. New PCs and phones join with a **one-time join code** the owner makes in Settings, Devices and security,
  Add device (it works once, for 30 minutes).
- **Owner changes are checked online.** Prices, products, staff, settings and undoing a sale are only accepted
  online when the owner has signed in with internet on. If the owner signs in offline, those changes wait and are
  sent at the owner's next online sign-in. New sales from any PC are always accepted.
- **The owner's PIN never leaves the online shop** for PCs and phones that joined online; there the owner signs in
  online, and 5 wrong PINs lock that person out for 15 minutes (on each PC too).
- **New PINs are 6 to 8 digits.** Older 4-digit PINs still work, and sign-in reminds the person to change it.
- **Devices…** lists every PC and phone and when it was last seen. Remove a lost phone and it stops syncing at once.
  **Switch off the old sync code** once every PC is on 0.2.0 and every phone has updated.
- **Change history…** shows every change to prices, staff, settings, sales and website orders, who made it and on
  which device. Nobody can edit or delete it.
- Product photos need the owner's online sign-in.

## 0.1.1
- **My sales** (was My sales today): staff pick Today, Yesterday, This week or This month and see their total,
  number of sales, cash/MoMo/card split, what they sold most, and every sale (double-click for the receipt).

## 0.1.0
- **New LAMAT Boxes and Decor logo** on the sign-in screen, and the gift-box mark in the top bar.
- New .exe and window icon: the gift box and balloons with no background.

## 0.0.9
- **Tidy tables.** Every table heading now lines up with its column (names on the left, money on the right),
  and the Website orders columns all fit, with the newest order at the top. Status shows New, Collected,
  Delivered or Cancelled; who handled it is in the order details.

## 0.0.8
- **New order popup.** When a website order arrives, a Lamat Luxe card pops up in the bottom-right corner,
  above other programs, with the customer, items, total, pickup or delivery (with the address) and whether it's
  paid. **Open order** takes you straight to it. The PC plays the Windows notification sound and the taskbar
  button flashes until you look. Each order pops up once on every PC, whoever is signed in.

## 0.0.7
- Checking for updates no longer uses GitHub's limited service (60 checks an hour for each internet
  connection), so several PCs in the shop can all check without being turned away.
- If the check can't reach GitHub, **Check for updates** now says so instead of "You have the newest version".

## 0.0.6
- Every PC hears about new versions, whoever is signed in: the app checks when it opens and every 2 hours
  while it stays open, and an **Update to …** button appears in the top bar for staff too.
- The sign-in screen shows the version and a **Check for updates** button.

## 0.0.5
- **Delivery.** Website orders for delivery show the address and landmark, and say "Pay on delivery".
  Take payment with **Delivered: take payment**, or **Delivered to customer** for orders paid online.
- **+ Delivery** on Sell adds the agreed delivery fee to any sale. It picks up the fee for the
  customer's area, and the fee isn't taxed (same as the website).
- **Settings > Website delivery**: pickup only, a fee for each area, one flat fee, free delivery, or a fee agreed
  by phone. Shared with the staff phone app and the website.
- Collecting a website delivery order now charges exactly the website's total (the fee was being taxed).
- Delivery fees are left out of best sellers. The Settings screen is tidier.

## 0.0.4
- **Product sizes.** In Products, add sizes to a product (like Small, Medium, Large or A4, A3), each with its
  own price. On Sell, tapping the product asks which size; the receipt shows e.g. "Pizza box (Large)".
  Leave the main price blank to show "from" the lowest size price.
- **Lamat Luxe look**: the gift-box logo on the sign-in screen and the new purple, magenta and blush colours.
- **Sturdier updates**: the new version no longer trips over the old one's temporary files when it opens,
  half-finished downloads are thrown away, and if the swap fails the app reopens the old version instead of
  getting stuck. Every new version is now test-updated on a Windows machine before it's published.

## 0.0.3
- **Product photos.** In Products, click a product, then **Choose photo…**. The photo is shrunk and stored online,
  so it shows on the Sell screen of every PC, in the staff phone app and on the shop website.
  **Change photo…** and **Remove photo** are there too. Online sharing must be on.

## 0.0.2
- New Lamat look to match the shop website and staff app: royal blue and pink, Outfit and Figtree fonts.
- New Lamat icon for the window and the .exe.

## 0.0.1
- New **Website orders** tab: orders from the shop website show up on the PC (and ring a bell when one arrives).
  - Pay at the shop: **Collected: take payment** puts the order in the cart; pick Cash, MoMo or Card.
  - Paid online: **Handed over to customer** once they collect. The sale is already counted.
  - **Cancel order** for unpaid orders the customer won't collect.
- Changes stay in step with the phone app and the other PCs.
- The version number now shows in the window title and in Settings.
