# Android SMS gateway demo

The Android sender phone uses its SIM to text registered demo customers.

## Hosted pilot

1. Deploy the backend and frontend changes before enabling the pilot. In Render, set `SMS_PUBLIC_PILOT=true`, `SMS_GATEWAY_TOKEN` to a fresh 64-character lowercase hexadecimal token, and `SMS_OTP_TEST_NUMBERS` to the comma-separated international phone numbers of consenting, registered test customers. Generate the token locally with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` and enter it directly in Render and the Android app. Keep `NODE_ENV=production` and use the existing TLS `REDIS_URL` beginning with `rediss://`. Save all SMS settings together.
2. Install the updated Android APK and open **Bulk Delivery SMS Gateway**. Enter `https://common-basket-api.onrender.com` and the Render gateway token. Tap **Start gateway** and leave the app open during testing. The sender phone and the recipients use their regular internet and cellular connections.
3. On the deployed site, select **Sign in with an SMS code**, request a code with an approved customer number, and verify the received SMS. Sign out and try password sign-in. A number outside the allowlist cannot request an SMS.
4. To stop the pilot, stop the gateway app and clear both SMS gateway values in Render with `SMS_PUBLIC_PILOT=false`. Save the settings together.

The hosted gateway polls every ten seconds while the app is open. Run it during demo sessions to limit Redis usage. Redis preserves challenge state, cooldowns, and verification attempts across backend restarts. Each code expires five minutes after it was requested. Password sign-in remains available if the sender or Redis is offline.

## Local demo

Your Windows laptop runs Express and the React demo. Only the sender phone and laptop need Tailscale when testers use the React demo on the laptop.

### Set up the laptop

1. Install Tailscale on both devices and join them to the same tailnet. Use Tailscale Serve for private access.
2. Register a customer account in the React demo for a consenting test recipient. The sender phone must be able to send ordinary SMS to that number.
3. Generate a fresh token with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Add it to `server/.env` as `SMS_GATEWAY_TOKEN`. Set `SMS_OTP_TEST_NUMBERS` to a comma-separated list of up to 10 recipients in international format, for example `+919000000001`. Keep the token private. Keep `NODE_ENV=development`.
4. Restart Express with `npm.cmd --prefix server run dev` and run the front end with `npm.cmd --prefix client run dev` from a separate terminal.
5. In an administrator PowerShell window, run `tailscale serve 4000`. Approve the HTTPS setup if prompted. Leave it running. On the sender phone, open the HTTPS URL it prints with `/api/health` appended. Expect `{"ready":true}`.

### Install and run the Android sender

1. Use the debug APK from `app/build/outputs/apk/debug/app-debug.apk` after building. If needed, open `android-gateway` in Android Studio, select its bundled JDK, install Android SDK Platform 35 and Build Tools 35, and build the debug APK. A command-line setup with JDK 17, Gradle 8.13 and the same SDK can run `gradle :app:assembleDebug` from this directory.
2. Enable USB debugging on your Android phone, connect it to the laptop, and accept **Allow USB debugging**. From the repository root, run the command below if the workspace SDK is present. If you installed the SDK separately, use its `adb` executable. Android classifies `SEND_SMS` as a restricted permission. Use the ADB install for the demo so you can allow SMS access. [Android permission reference](https://developer.android.com/reference/android/Manifest.permission#SEND_SMS)
3. Open **Bulk Delivery SMS Gateway**, enter the HTTPS `.ts.net` URL without `/api/health`, and paste the gateway token. Tap **Start gateway**, allow SMS permission, then tap **Start gateway** again. Leave the app onscreen. On a dual-SIM phone, select a default SIM for texts.
4. Open the React demo on the laptop. Under **SMS sign-in for demo customers**, request a code for the registered test number. Enter the received code in the React demo. The sender app reports whether Android handed the text to the carrier. The received text and successful login confirm delivery.

```powershell
& .\android-gateway\.tools\sdk\platform-tools\adb.exe install -r .\android-gateway\app\build\outputs\apk\debug\app-debug.apk
```

## How the local demo works

Express accepts requests only for registered customer accounts in `SMS_OTP_TEST_NUMBERS`. It generates a six-digit code with a five-minute lifetime. The Android app polls the authenticated claim endpoint every three seconds. Each job can be claimed once, and a successful code can create only one session. Express allows five guesses per code and at most five SMS requests per number per hour, with a one-minute cooldown. Use a single Express instance for the demo. Restarting it clears outstanding codes and the in-memory request counters.

The phone uses its SIM plan to send each SMS. If the phone is offline, the gateway reports an error and password login remains available. Remove both gateway variables and restart Express to disable the demo. Stop Tailscale Serve when you finish.
