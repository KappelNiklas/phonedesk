package de.niki1909.phoneemulator.handy;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.IOException;

public class MainActivity extends Activity {
    private static final int CONSENT = 1, NOTIFY = 2;
    private static final int FULL = ViewGroup.LayoutParams.MATCH_PARENT, WRAP = ViewGroup.LayoutParams.WRAP_CONTENT;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static MainActivity visible;

    private Store store;
    private boolean connecting, tried;
    private FaceView face;
    private TextView title, text, controlText;
    private Button connect, allow, forget;

    /** Something about the connection changed. Can be called from any thread. */
    static void changed() { MAIN.post(() -> { if (visible != null) visible.draw(); }); }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        store = new Store(this);
        build();
        if (saved == null) open(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) { super.onNewIntent(intent); open(intent); }
    @Override protected void onResume() {
        super.onResume();
        visible = this;
        draw();
        if (tried && ControlService.instance == null && Build.VERSION.SDK_INT >= 33) explainLock();
        tried = false;
    }
    @Override protected void onPause() { if (visible == this) visible = null; super.onPause(); }
    @Override public boolean dispatchTouchEvent(MotionEvent e) { face.look(e); return super.dispatchTouchEvent(e); }

    /* ---------- connect ---------- */

    /** The pairing page opens the app with everything it needs to know about the PC. */
    private void open(Intent intent) {
        Uri link = intent.getData();
        if (link == null) return;
        intent.setData(null);
        if (Link.current != null) Link.current.close();
        if (store.pair(link)) connect(); else CaptureService.trouble = "Der Code ist unvollständig. Scanne ihn am PC noch einmal.";
    }

    private void connect() {
        if (connecting) return;
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            && !getPreferences(MODE_PRIVATE).getBoolean("asked", false)) {
            getPreferences(MODE_PRIVATE).edit().putBoolean("asked", true).apply();
            requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, NOTIFY);
            return;
        }
        connecting = true;
        CaptureService.trouble = null;
        draw();
        new Thread(() -> {
            String problem = null;
            try {
                Link link = Link.open(getApplicationContext(), store);
                Link.current = link;
                link.listen();
            } catch (Link.Refused e) {
                problem = e.getMessage();
            } catch (IOException e) {
                problem = "Der PC ist nicht erreichbar. Läuft PhoneEmulator dort, und sind beide im selben WLAN? Klappt es trotzdem nicht, scanne den Code am PC noch einmal.";
            }
            String trouble = problem;
            runOnUiThread(() -> {
                connecting = false;
                CaptureService.trouble = trouble;
                draw();
                if (trouble == null) askForScreen();
            });
        }).start();
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) { if (code == NOTIFY) connect(); }

    private void askForScreen() {
        MediaProjectionManager manager = getSystemService(MediaProjectionManager.class);
        startActivityForResult(Build.VERSION.SDK_INT >= 34 ? manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay()) : manager.createScreenCaptureIntent(), CONSENT);
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        if (code != CONSENT || Link.current == null) return;
        if (result == RESULT_OK) startForegroundService(new Intent(this, CaptureService.class).putExtra("consent", data));
        else Link.current.close();
    }

    /* ---------- control ---------- */

    private void allowControl() {
        new AlertDialog.Builder(this).setTitle("Steuerung erlauben")
            .setMessage("Tippe in der nächsten Liste auf PhoneEmulator und schalte es ein.\n\nDamit kann dein PC tippen, wischen und schreiben, aber nur, solange die Verbindung steht.")
            .setPositiveButton("Weiter", (d, w) -> { tried = true; startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)); })
            .setNegativeButton("Abbrechen", null).show();
    }

    /**
     * Since version 13 Android refuses this permission at first for apps from outside of the Play Store.
     * The way around it only appears in the app info after the first attempt, so it is explained afterwards.
     */
    private void explainLock() {
        new AlertDialog.Builder(this).setTitle("Hat Android den Zugriff verweigert?")
            .setMessage("Das macht Android bei allen Apps, die nicht aus dem Play Store kommen. So gibst du ihn frei:\n\n1. Öffne die App-Info.\n2. Tippe oben rechts auf ⋮ und dann auf „Eingeschränkte Einstellungen zulassen“.\n3. Geh hierher zurück und tippe noch einmal auf „Erlauben“.")
            .setPositiveButton("App-Info", (d, w) -> startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))))
            .setNegativeButton("Schließen", null).show();
    }

    private void forgetPc() {
        new AlertDialog.Builder(this).setTitle("Diesen PC vergessen?").setMessage("Danach musst du den Code am PC neu scannen.")
            .setNegativeButton("Abbrechen", null)
            .setPositiveButton("Vergessen", (d, w) -> { store.forget(); CaptureService.trouble = null; draw(); }).show();
    }

    /* ---------- screen ---------- */

    private int dp(float v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    private GradientDrawable box(int color, float radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setCornerRadius(dp(radius));
        shape.setColor(getColor(color));
        return shape;
    }

    private TextView label(float size, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setTextSize(size);
        t.setTextColor(getColor(color));
        if (bold) t.setTypeface(Typeface.create("sans-serif", Typeface.BOLD));
        t.setLineSpacing(0, 1.12f);
        return t;
    }

    private Button button(String name, int background, int color, View.OnClickListener action) {
        Button b = new Button(this, null, 0);
        b.setText(name);
        b.setAllCaps(false);
        b.setGravity(Gravity.CENTER);
        b.setTextSize(17);
        b.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        b.setTextColor(getColor(color));
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(0x30888888), box(background, 18), null));
        b.setPadding(dp(22), 0, dp(22), 0);
        b.setMinHeight(dp(56));
        b.setClickable(true);
        b.setFocusable(true);
        b.setOnClickListener(action);
        return b;
    }

    private static <T extends View> T add(LinearLayout list, T view, int height, int top) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(FULL, height);
        p.topMargin = top;
        list.addView(view, p);
        return view;
    }

    private LinearLayout column() {
        LinearLayout list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        return list;
    }

    private void build() {
        LinearLayout list = column();
        face = add(list, new FaceView(this), dp(230), 0);
        title = add(list, label(31, R.color.ink, true), WRAP, dp(26));
        text = add(list, label(17, R.color.soft, false), WRAP, dp(8));
        connect = add(list, button("Verbinden", R.color.accent, R.color.accent_ink, v -> {
            if (!CaptureService.running) connect(); else if (Link.current != null) Link.current.close();
        }), WRAP, dp(24));

        LinearLayout card = add(list, column(), WRAP, dp(28));
        card.setPadding(dp(20), dp(18), dp(20), dp(20));
        card.setBackground(box(R.color.raised, 24));
        add(card, label(19, R.color.ink, true), WRAP, 0).setText("Steuerung vom PC");
        controlText = add(card, label(15.5f, R.color.soft, false), WRAP, dp(4));
        allow = add(card, button("Erlauben", R.color.ground, R.color.ink, v -> allowControl()), WRAP, dp(14));
        forget = add(list, button("Diesen PC vergessen", R.color.ground, R.color.soft, v -> forgetPc()), WRAP, dp(12));

        ScrollView scroll = new ScrollView(this);
        scroll.setClipToPadding(false);
        scroll.addView(list);
        scroll.setPadding(dp(22), dp(18), dp(22), dp(18));
        if (Build.VERSION.SDK_INT >= 30) scroll.setOnApplyWindowInsetsListener((v, insets) -> {
            Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            v.setPadding(dp(22) + i.left, dp(18) + i.top, dp(22) + i.right, dp(18) + i.bottom);
            return insets;
        });
        setContentView(scroll);
    }

    private void draw() {
        boolean known = store.known(), on = CaptureService.running, allowed = ControlService.instance != null;
        String pc = store.name(), trouble = CaptureService.trouble;
        face.awake(on || connecting);
        title.setText(connecting ? "Verbindet sich" : on ? "Mit " + pc + " verbunden" : trouble != null ? "Nicht verbunden" : known ? "Bereit zum Verbinden" : "Noch kein PC");
        text.setText(connecting ? "Das dauert nur einen Moment."
            : on ? "Dein Bildschirm ist auf dem PC zu sehen."
            : trouble != null ? trouble
            : known ? "Tippe auf Verbinden, dann erscheint dieses Handy auf " + pc + ". Android fragt jedes Mal, ob es den Bildschirm übertragen darf."
            : "Öffne PhoneEmulator auf dem PC, wähle „Echtes Handy“ und scanne den Code mit der Kamera.");
        connect.setVisibility(known ? View.VISIBLE : View.GONE);
        connect.setEnabled(!connecting);
        connect.setAlpha(connecting ? .5f : 1);
        connect.setText(on ? "Trennen" : "Verbinden");
        controlText.setText(allowed ? "Erlaubt. Dein PC kann tippen, wischen und schreiben, solange die Verbindung steht." : "Noch nicht erlaubt. Bis dahin kannst du am PC nur zuschauen.");
        allow.setVisibility(allowed ? View.GONE : View.VISIBLE);
        forget.setVisibility(known && !on && !connecting ? View.VISIBLE : View.GONE);
    }
}
