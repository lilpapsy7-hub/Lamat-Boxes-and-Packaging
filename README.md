# Shop Sales

A Windows sales app for the counter: staff sign in with a PIN, tap products to fill the cart,
and record whether the customer paid by Cash, MoMo or Card. The owner manages products, staff,
tax rate and reports (daily close by payment method, sales by staff, best sellers, CSV download).

Sales are saved on the PC in `%APPDATA%\ShopSales\shop.db`. Back up that file to keep your sales safe.

## Make the .exe (once)
1. Install Python from https://www.python.org/downloads/ and tick **Add python.exe to PATH**.
2. Double-click `build_exe.bat`. It runs the tests and makes `dist\ShopSales.exe`.
3. Copy `ShopSales.exe` anywhere (for example the Desktop) and double-click it.
   If Windows SmartScreen warns, choose **More info**, then **Run anyway**.

## Run without building
`python main.py`

## Sharing sales between PCs
Each PC keeps its own copy and keeps selling if the network or internet drops. Every minute,
and after each sale, it swaps changes with the other PCs. Sales, products, prices, staff, the
shop name and tax rate are all shared. If the same thing is changed on two PCs, the newest change wins.

On the owner's PC, open **Settings > Set up sharing…** and use one or both:
- **Shop folder:** a folder every PC can open, such as a shared network folder (`\\SHOP-PC\ShopSales`)
  or a OneDrive / Google Drive folder. Works on the shop network without internet.
- **Online:** type a sync code of at least 8 characters. The first PC to sync sets the code;
  every other PC must use the same one. Keep it private.

On each new PC, choose **Join my existing shop…** on the first screen and enter the same folder and/or code.
Your staff, products and past sales are copied over, then sign in as usual.

## First run
Create the owner account (shop name, your name, PIN). Then add products in **Products**
and staff in **Settings**.
