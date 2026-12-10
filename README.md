# Stock Checker

A small Windows app that lives in the notification area (system tray) and shows a watchlist of stocks and cryptocurrencies in a compact window anchored to the bottom-right corner of the screen.

<p align="center">
  <img src="docs/screenshots/main-view.png" width="32%" alt="Watchlist in the dark theme: six fictional symbols with prices, daily changes and intraday charts">
  <img src="docs/screenshots/chart-view.png" width="32%" alt="Large one-year chart of a fictional symbol, with the price and date of the point under the pointer">
  <img src="docs/screenshots/light-theme.png" width="32%" alt="Watchlist in the light theme over five days, with the detail panel of one symbol open">
</p>

*Watchlist, large chart and light theme, in demo mode. All companies, symbols and prices in these screenshots are fictional.*

## Features

**Watchlist**
- Built-in search by company name or ticker (for example "shopify", "SHOP.TO", "bitcoin"), with suggestions and full keyboard support
- US (NYSE, NASDAQ), Canadian (TSX, TSXV) stocks and ETFs, and cryptocurrencies
- Price, change, market state (Open, Pre-market, After hours, Closed, 24h) and delay indicator
- Market breadth bar: symbols up, symbols down and average change

**Charts**
- Small chart on every row, with the starting price as a dashed line
- Periods: 1D (last 24 hours for cryptocurrencies), 5D, 1M, YTD, 1Y, 5Y and the full history. The chart, the change and the market breadth follow the chosen period; alerts and the tray summary stay on the daily change
- Click a chart to open it large: the price, the date and the change since the start of the period are shown for the point under the pointer, or step through points with the arrow keys
- The large chart uses the finest data Yahoo keeps: hourly points over the last two years, daily points before. Every trading day gets the same width, so nights and weekends take no room

**Portfolio**
- Enter the quantity held and, if you like, the average cost per unit for any symbol
- Portfolio mode (briefcase button) lists only the symbols you hold, with their market value, the value change over the chosen period and the total gain against the average cost
- Totals per currency (USD and CAD are added up separately, without conversion)

**Alerts and tray**
- Price and daily change alerts shown as Windows notifications, firing once per crossing
- Tray tooltip summary and an icon that turns green, red or grey with the average daily change

**Window**
- Popup mode (closes when you click elsewhere or press Escape) or pinned mode (always visible)
- Always reopens on the watchlist, whatever was open when it was closed
- Trading-screen look, dark by default with an optional light theme, JetBrains Mono for figures
- Zoom from 100 % to 200 % (125 % by default), optional start with Windows

## Download

1. Open the **Releases** page of this repository.
2. Download `stock-checker-<version>-windows-setup.exe` (installer, recommended) or `stock-checker-<version>-windows.exe` (portable, no installation).
3. Optional: check the file against its `.sha256` file:

   ```powershell
   Get-FileHash .\stock-checker-v1.0.0-windows-setup.exe -Algorithm SHA256
   ```

The executables are not code-signed, so Windows SmartScreen may show a warning on first launch ("More info", then "Run anyway"). Windows notifications work best with the installed version: a portable executable may not show them, or show them under another name.

Requirements: Windows 10 or 11 (64-bit) with the Microsoft Edge WebView2 runtime, included in Windows 11.

## Usage

- Left-click the tray icon to open or close the window; right-click for the menu (Show/Hide, Pin window, Refresh now, Settings, Start with Windows, Quit).
- Type in the search field (Ctrl + F or `/`), then press Enter or click a result to add it.
- Pick a period with the buttons under the market breadth bar (1D to All). The choice is remembered.
- Click a row (or press Enter on it) to see the day and period ranges, enter a position (quantity and average cost), edit alerts, open the large chart or remove the symbol. Delete removes the focused row. Symbols are listed in alphabetical order, in the window and in the tray tooltip.
- Click the briefcase button to switch between the watchlist and portfolio mode. The choice is remembered.
- Click a row's small chart to open the large one. Move the pointer over it, or use Left and Right (Shift for bigger steps, Home and End for the ends). Escape or Back returns to the watchlist.
- Ctrl + plus, Ctrl + minus and Ctrl + mouse wheel change the zoom; Ctrl + 0 returns to 125 %.
- Ctrl + Shift + D shows diagnostics: display refresh rate, frame times and data source statistics.

The watchlist is limited to 30 symbols. Quotes refresh every 15 seconds by default (5 to 60 seconds in Settings); closed markets are checked every 5 minutes.

## Market data

Quotes and price histories come from Yahoo Finance through its public, **unofficial** endpoints. No account or key is needed, but these endpoints can change or stop working at any time. TSX and TSXV quotes are typically delayed by 15 minutes. Histories are loaded only when a period is chosen and kept in memory for 5 minutes (5D) to 6 hours (5Y, All); the detailed full history of an old stock is about 1.6 MB. The data is for information only and is not investment advice. You are responsible for respecting Yahoo's terms of use.

## Demo mode

Start the app with `--demo` (or the environment variable `DEMO=1`) to use fictional companies and generated prices, offline. A "Demo data" banner is always visible in this mode.

## Development

Prerequisites: Node.js (version in `.nvmrc`), Rust (version in `rust-toolchain.toml`) with the MSVC build tools, and WebView2.

```powershell
npm ci
npm run tauri dev          # run the app
npm test                   # interface tests
cargo test --manifest-path src-tauri/Cargo.toml
npx tauri build            # portable exe and NSIS installer in src-tauri/target/release
```

`npm run dev` alone serves the interface in a browser with fictional data, for layout work. URL options: `?count=0|5|30`, `?search=text`, `?zoom=1.5`, `?expand=ACMA`, `?chart=ACMA`, `?range=Year`, `?theme=light`, `?portfolio=1`, `?settings=1`, `?stale=1`, `?warning=1`, `?diag=1`.

Settings are stored in `%APPDATA%\com.stockchecker.app\settings.json`. No environment configuration is required.

### Performance

Measured on the release build in demo mode, window hidden, 30 seconds: about 0.1 % of one CPU core and 30 MB for the main process (about 380 MB including the shared WebView2 processes).

### Releases

`.github/workflows/release.yml` builds the app on `windows-latest` when a release is published, sets the version from the tag (for example `v1.2.0`), and attaches the portable executable, the installer and their SHA-256 checksums to the release. It can also be started by hand from the Actions tab (files are then saved as a workflow artifact).

## Project structure

```
src/                    Interface (TypeScript, no framework)
  main.ts               Window layout, views, keyboard shortcuts, zoom, sizing
  watchlist.ts          Rows, detail panel, position and alerts editors
  portfolio.ts          Position values, gains and totals per currency
  periods.ts            Period choices, history cache, change over a period
  chartView.ts          Large chart with pointer and keyboard readout
  sparkline.ts          Small row charts
  search.ts             Search with suggestions
  settingsPanel.ts      Settings view
  mock.ts               Fictional data for the browser preview
src-tauri/src/          Backend (Rust)
  provider/             Data sources: Yahoo Finance and demo
  poller.rs             Periodic refresh, alerts, notifications
  tray.rs               Tray icon, menu, tooltip
  window.rs, position.rs  Window placement next to the notification area
  settings.rs           Settings file
scripts/generate-icons.mjs  Generates tray and application icons
```

## License

MIT, see [LICENSE](LICENSE). The bundled JetBrains Mono font is under the SIL Open Font License 1.1.
