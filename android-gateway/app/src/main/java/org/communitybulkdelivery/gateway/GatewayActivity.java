package org.communitybulkdelivery.gateway;

import android.Manifest;
import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.telephony.SmsManager;
import android.text.InputType;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.net.ssl.HttpsURLConnection;

public class GatewayActivity extends Activity {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final Map<String, Connection> pending = new HashMap<>();
    private final String resultAction = "org.communitybulkdelivery.gateway.SMS_RESULT." + UUID.randomUUID();
    private final Runnable poll = this::pollGateway;
    private EditText url;
    private EditText token;
    private TextView status;
    private Button toggle;
    private Connection running;

    private final BroadcastReceiver resultReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            String jobId = intent.getStringExtra("job_id");
            Connection connection = pending.remove(jobId);
            if (connection == null) return;
            boolean sent = getResultCode() == Activity.RESULT_OK;
            note(sent ? "SMS sent to carrier." : "SMS send failed. Check the SIM and default SMS settings.");
            report(connection, jobId, sent);
        }
    };

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        int padding = (int) (24 * getResources().getDisplayMetrics().density);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setPadding(padding, padding, padding, padding);
        TextView title = new TextView(this);
        title.setTextSize(24);
        title.setText("Bulk Delivery SMS Gateway");
        layout.addView(title);
        url = new EditText(this);
        url.setSingleLine();
        url.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        url.setHint("https://common-basket-api.onrender.com");
        url.setContentDescription("Tailscale server URL");
        layout.addView(url);
        token = new EditText(this);
        token.setSingleLine();
        token.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        token.setHint("Gateway token");
        token.setContentDescription("Gateway token");
        layout.addView(token);
        toggle = new Button(this);
        toggle.setText("Start gateway");
        layout.addView(toggle);
        status = new TextView(this);
        status.setText("Keep this screen open while testing.");
        layout.addView(status);
        ScrollView scroll = new ScrollView(this);
        scroll.setFitsSystemWindows(true);
        scroll.addView(layout);
        setContentView(scroll);
        toggle.setOnClickListener(view -> {
            if (running == null) start(); else stop();
        });
        IntentFilter filter = new IntentFilter(resultAction);
        filter.addDataScheme("bulk-sms");
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(resultReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(resultReceiver, filter);
    }

    private void start() {
        if (checkSelfPermission(Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.SEND_SMS}, 1);
            note("Allow SMS permission, then tap Start again.");
            return;
        }
        try {
            running = new Connection(url.getText().toString().trim(), token.getText().toString().trim());
        } catch (IllegalArgumentException error) {
            note("Enter the Common Basket Render URL or a Tailscale HTTPS URL, and the 64-character gateway token.");
            return;
        }
        url.setEnabled(false);
        token.setEnabled(false);
        toggle.setText("Stop gateway");
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        note("Connecting to the gateway…");
        main.post(poll);
    }

    private void stop() {
        running = null;
        main.removeCallbacks(poll);
        url.setEnabled(true);
        token.setEnabled(true);
        toggle.setText("Start gateway");
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        note("Gateway stopped.");
    }

    private void pollGateway() {
        Connection connection = running;
        if (connection == null) return;
        network.execute(() -> {
            try {
                JSONObject job = connection.post("/claim", "{}");
                main.post(() -> {
                    if (connection != running) {
                        if (job != null) report(connection, job.optString("jobId"), false);
                        return;
                    }
                    if (job != null) sendSms(connection, job);
                    else if (status.getText().toString().startsWith("Connecting")) note("Connected. Waiting for requests.");
                    main.postDelayed(poll, connection.pollDelay);
                });
            } catch (Exception error) {
                main.post(() -> {
                    if (connection != running) return;
                    note(error instanceof GatewayResponse ? error.getMessage() : "Cannot reach the server. Check the URL and network connection.");
                    main.postDelayed(poll, connection.pollDelay * 2);
                });
            }
        });
    }

    private void sendSms(Connection connection, JSONObject job) {
        String jobId = job.optString("jobId");
        String number = job.optString("phone");
        String message = job.optString("message");
        if (!jobId.matches("[a-f0-9-]{36}") || !number.matches("\\+[1-9]\\d{7,14}") || message.isEmpty() || message.length() > 160) {
            note("Received an invalid SMS job.");
            return;
        }
        Intent result = new Intent(resultAction).setPackage(getPackageName()).setData(Uri.parse("bulk-sms://job/" + jobId));
        result.putExtra("job_id", jobId);
        PendingIntent receipt = PendingIntent.getBroadcast(this, 0, result,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_ONE_SHOT);
        try {
            pending.put(jobId, connection);
            SmsManager sms = Build.VERSION.SDK_INT >= 31 ? getSystemService(SmsManager.class) : SmsManager.getDefault();
            sms.sendTextMessage(number, null, message, receipt, null);
            note("Waiting for the carrier to accept the SMS…");
            main.postDelayed(() -> {
                if (pending.remove(jobId) != null) note("No send result received. Check the phone before requesting another code.");
            }, 30_000);
        } catch (RuntimeException failure) {
            pending.remove(jobId);
            receipt.cancel();
            note("Cannot send SMS. Check permission, cellular service and the default SMS SIM.");
            report(connection, jobId, false);
        }
    }

    private void report(Connection connection, String jobId, boolean sent) {
        if (!jobId.matches("[a-f0-9-]{36}") || network.isShutdown()) return;
        network.execute(() -> {
            try {
                connection.post("/jobs/" + jobId + "/result", sent ? "{\"status\":\"sent\"}" : "{\"status\":\"failed\"}");
            } catch (Exception failure) {
                main.post(() -> note("Could not report the SMS status to Express."));
            }
        });
    }

    private void note(String message) {
        status.setText(message);
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (running != null) stop();
    }

    @Override
    protected void onDestroy() {
        unregisterReceiver(resultReceiver);
        main.removeCallbacksAndMessages(null);
        network.shutdownNow();
        super.onDestroy();
    }

    private static final class GatewayResponse extends Exception {
        GatewayResponse(int code) {
            super("Gateway returned HTTP " + code + ". Check the URL, token and server settings.");
        }
    }

    private static final class Connection {
        private final String base;
        private final String token;
        private final int pollDelay;

        Connection(String url, String token) {
            URI uri = URI.create(url);
            String host = uri.getHost();
            String path = uri.getPath();
            boolean hosted = "common-basket-api.onrender.com".equals(host);
            if (!"https".equals(uri.getScheme()) || host == null || (!hosted && !host.endsWith(".ts.net"))
                    || uri.getPort() != -1 || (path != null && !path.isEmpty() && !"/".equals(path))
                    || uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null
                    || !token.matches("[a-f0-9]{64}")) {
                throw new IllegalArgumentException();
            }
            this.base = "https://" + host + "/api/auth/sms-gateway";
            this.token = token;
            this.pollDelay = hosted ? 10_000 : 3000;
        }

        JSONObject post(String path, String body) throws Exception {
            HttpsURLConnection request = (HttpsURLConnection) URI.create(base + path).toURL().openConnection();
            try {
                request.setInstanceFollowRedirects(false);
                request.setConnectTimeout(5000);
                request.setReadTimeout(5000);
                request.setRequestMethod("POST");
                request.setRequestProperty("Authorization", "Bearer " + token);
                request.setRequestProperty("Content-Type", "application/json");
                request.setDoOutput(true);
                try (OutputStream stream = request.getOutputStream()) {
                    stream.write(body.getBytes(StandardCharsets.UTF_8));
                }
                int code = request.getResponseCode();
                if (code == 204) return null;
                if (code != 200) throw new GatewayResponse(code);
                try (InputStream stream = request.getInputStream(); ByteArrayOutputStream buffer = new ByteArrayOutputStream()) {
                    byte[] bytes = new byte[1024];
                    for (int length; (length = stream.read(bytes)) != -1;) {
                        if (buffer.size() + length > 4096) throw new IllegalStateException("Gateway response too large.");
                        buffer.write(bytes, 0, length);
                    }
                    return new JSONObject(new String(buffer.toByteArray(), StandardCharsets.UTF_8));
                }
            } finally {
                request.disconnect();
            }
        }
    }

}
