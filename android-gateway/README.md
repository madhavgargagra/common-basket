# Android SMS gateway demo

Your Windows laptop runs Express and the React demo. The Android sender phone uses its SIM to text registered demo customers. Only the sender phone and laptop need Tailscale when testers use the React demo on the laptop.

## Set up the laptop

1. Install Tailscale on both devices and join them to the same tailnet. Use Tailscale Serve for private access.
2. Register a customer account in the React demo for a consenting test recipient. The sender phone must be able to send ordinary SMS to that number.
3. Generate a fresh token with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Add it to `server/.env` as `SMS_GATEWAY_TOKEN`. Set `SMS_OTP_TEST_NUMBERS` to a comma-separated list of up to 10 recipients in international format, for example `+919000000001`. Keep the token private. Keep `NODE_ENV=development`.
4. Restart Express with `npm.cmd --prefix server run dev` and run the front end with `npm.cmd --prefix client run dev` from a separate terminal.
5. In an administrator PowerShell window, run `tailscale serve 4000`. Approve the HTTPS setup if prompted. Leave it running. On the sender phone, open the HTTPS URL it prints with `/api/health` appended. Expect `{"ready":true}`.

## Install and run the Android sender

1. Use the debug APK from `app/build/outputs/apk/debug/app-debug.apk` after building. If needed, open `android-gateway` in Android Studio, select its bundled JDK, install Android SDK Platform 35 and Build Tools 35, and build the debug APK. A command-line setup with JDK 17, Gradle 8.13 and the same SDK can run `gradle :app:assembleDebug` from this directory.
2. Enable USB debugging on your Android phone, connect it to the laptop, and accept **Allow USB debugging**. From the repository root, run the command below if the workspace SDK is present. If you installed the SDK separately, use its `adb` executable. Android classifies `SEND_SMS` as a restricted permission. Use the ADB install for the demo so you can allow SMS access. [Android permission reference](https://developer.android.com/reference/android/Manifest.permission#SEND_SMS)
3. Open **Bulk Delivery SMS Gateway**, enter the HTTPS `.ts.net` URL without `/api/health`, and paste the gateway token. Tap **Start gateway**, allow SMS permission, then tap **Start gateway** again. Leave the app onscreen. On a dual-SIM phone, select a default SIM for texts.
4. Open the React demo on the laptop. Under **SMS sign-in for demo customers**, request a code for the registered test number. Enter the received code in the React demo. The sender app reports whether Android handed the text to the carrier. The received text and successful login confirm delivery.

```powershell
& .\android-gateway\.tools\sdk\platform-tools\adb.exe install -r .\android-gateway\app\build\outputs\apk\debug\app-debug.apk
```

## How it works

Express accepts requests only for registered customer accounts in `SMS_OTP_TEST_NUMBERS`. It generates a six-digit code with a five-minute lifetime. The Android app polls the authenticated claim endpoint every three seconds. Each job can be claimed once, and a successful code can create only one session. Express allows five guesses per code and at most five SMS requests per number per hour, with a one-minute cooldown. Use a single Express instance for the demo. Restarting it clears outstanding codes and the in-memory request counters.

The phone uses its SIM plan to send each SMS. If the phone is offline, the gateway reports an error and password login remains available. Remove both gateway variables and restart Express to disable the demo. Stop Tailscale Serve when you finish.
