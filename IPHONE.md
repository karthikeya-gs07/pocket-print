# Pocket Print on iPhone

iPhone browsers can't use Bluetooth, so on iPhone Pocket Print runs as a real app. It's the same app as the website, wrapped with [Capacitor](https://capacitorjs.com), and it talks to the printer through native Bluetooth.

## One-time setup (on your Mac)

1. **Install Xcode** from the Mac App Store. It's free and about 15 GB. Open it once, accept the licence, and when it asks which platforms to add, tick **iOS**.
2. **Install the project's tools.** In Terminal:
   ```bash
   cd ~/Desktop/"Thermal Printer"
   npm install
   ```

## Put the app on your iPhone

1. In Terminal, from the project folder:
   ```bash
   npm run ios
   ```
   This copies the latest web files into the app and opens it in Xcode.
2. In Xcode, click **App** in the left sidebar, then the **Signing & Capabilities** tab.
   - **Team:** choose your Apple ID. If it isn't there, pick **Add an Account…** and sign in. A free Apple ID shows up as "(Personal Team)".
   - If Xcode says the bundle identifier `com.karthikeyags.pocketprint` isn't available, change it to something unique, like `com.yourname.pocketprint`.
3. Plug your iPhone into the Mac with a cable. On the iPhone, tap **Trust** if asked.
4. On the iPhone, turn on **Settings → Privacy & Security → Developer Mode**. It restarts the phone once.
5. In Xcode's toolbar, choose your iPhone as the run destination, then press **Run** (▶ or ⌘R).
6. The first time only: on the iPhone, go to **Settings → General → VPN & Device Management**, tap your Apple ID under Developer App, and tap **Trust**.
7. Open **Pocket Print**, allow Bluetooth when asked, tap **Connect**, and pick your printer.

## Keeping it working

- **Free Apple ID:** apps you install this way stop opening after **7 days**. To refresh it, plug the iPhone in and press **Run** in Xcode again (step 5).
- **Apple Developer Program ($99 a year):** the app keeps working for a year, and you can send updates to your phone through TestFlight without a cable.
- **After changing the code:** run `npm run ios` again, then press Run in Xcode.

## How it fits together

| File | What it does |
|---|---|
| `native-ble.js` | In the iPhone app, gives the native Bluetooth plugin the same shape as the browser's Web Bluetooth, so `printer.js` works unchanged. In a browser it does nothing. |
| `vendor/capacitor.js`, `vendor/bluetooth-le.js` | Capacitor and the Bluetooth plugin (from `node_modules`), loaded as plain scripts |
| `capacitor.config.json` | App name, ID and the printer-picker wording |
| `scripts/build-web.mjs` | Copies the web app into `www/`, which goes inside the iPhone app |
| `ios/` | The Xcode project |

If you update the Capacitor or Bluetooth packages, copy the two vendor files again from `node_modules/@capacitor/core/dist/capacitor.js` and `node_modules/@capacitor-community/bluetooth-le/dist/plugin.js`.
