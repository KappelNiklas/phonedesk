package de.niki1909.phoneemulator.handy;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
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
    private static final int CONSENT = 1, PERMISSIONS = 2, SOUND = 3, SCAN = 4;
    private static final int FULL = ViewGroup.LayoutParams.MATCH_PARENT, WRAP = ViewGroup.LayoutParams.WRAP_CONTENT;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static MainActivity visible;

    private Store store;
    private boolean connecting, tried;
    private FaceView face;
    private TextView title, text, controlText;
    private View sound; // only there while the permission is missing
    private Button connect, scan, allow, forget;

    /** Something about the connection changed. Can be called from any thread. */
    static void changed() { MAIN.post(() -> { if (visible != null) visible.draw(); }); }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        store = new Store(this);
        build();
        if (saved == null) opened(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) { super.onNewIntent(intent); opened(intent); }
    @Override protected void onResume() {
        super.onResume();
        visible = this;
        draw();
        if (tried && ControlService.instance == null && Build.VERSION.SDK_INT >= 33) explainLock();
        tried = false;
        if (CaptureService.instance != null) CaptureService.instance.listen(); // the permission can also be given in the settings
    }
    @Override protected void onPause() { if (visible == this) visible = null; super.onPause(); }
    @Override public boolean dispatchTouchEvent(MotionEvent e) { face.look(e); return super.dispatchTouchEvent(e); }

    /* ---------- connect ---------- */

    /** The pairing page opens the app with everything it needs to know about the PC. */
    private void opened(Intent intent) {
        Uri link = intent.getData();
        if (link == null) return;
        intent.setData(null);
        pair(link);
    }

    private void pair(Uri link) {
        if (Link.current != null) Link.current.close();
        if (store.pair(link)) connect(); else CaptureService.trouble = "Der Code ist unvollständig. Scanne ihn am PC noch einmal.";
    }

    private void connect() {
        if (connecting) return;
        if (!getPreferences(MODE_PRIVATE).getBoolean("asked for sound", false)) {
            getPreferences(MODE_PRIVATE).edit().putBoolean("asked for sound", true).apply();
            requestPermissions(Build.VERSION.SDK_INT >= 33 ? new String[] { Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS }
                : new String[] { Manifest.permission.RECORD_AUDIO }, PERMISSIONS);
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
                problem = "Der PC ist nicht erreichbar. Läuft PhoneDesk dort, und sind beide im selben WLAN? Klappt es trotzdem nicht, scanne den Code am PC noch einmal.";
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

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        if (code == PERMISSIONS) { connect(); return; }
        if (hasSound()) { if (CaptureService.instance != null) CaptureService.instance.listen(); }
        // After two refusals Android does not ask any more.
        else if (!shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO)) openInfo();
        draw();
    }

    private boolean hasSound() { return checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED; }

    private void openInfo() { startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))); }

    private void askForScreen() {
        MediaProjectionManager manager = getSystemService(MediaProjectionManager.class);
        startActivityForResult(Build.VERSION.SDK_INT >= 34 ? manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay()) : manager.createScreenCaptureIntent(), CONSENT);
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        if (code == SCAN && result == RESULT_OK) pair(data.getData());
        if (code != CONSENT || Link.current == null) return;
        if (result == RESULT_OK) startForegroundService(new Intent(this, CaptureService.class).putExtra("consent", data));
        else Link.current.close();
    }

    /* ---------- control ---------- */

    private void allowControl() {
        new AlertDialog.Builder(this).setTitle("Steuerung erlauben")
            .setMessage("Tippe in der nächsten Liste auf PhoneDesk und schalte es ein.\n\nDamit kann dein PC tippen, wischen und schreiben, aber nur, solange die Verbindung steht.")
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
            .setPositiveButton("App-Info", (d, w) -> openInfo())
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

    private Button button(String name, int background, int color, View.OnClickListener action) { return button(this, name, background, color, action); }

    static Button button(Context context, String name, int background, int color, View.OnClickListener action) {
        float density = context.getResources().getDisplayMetrics().density;
        GradientDrawable shape = new GradientDrawable();
        shape.setCornerRadius(18 * density);
        shape.setColor(context.getColor(background));
        Button b = new Button(context, null, 0);
        b.setText(name);
        b.setAllCaps(false);
        b.setGravity(Gravity.CENTER);
        b.setTextSize(17);
        b.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        b.setTextColor(context.getColor(color));
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(0x30888888), shape, null));
        b.setPadding(Math.round(22 * density), 0, Math.round(22 * density), 0);
        b.setMinHeight(Math.round(56 * density));
        b.setClickable(true);
        b.setFocusable(true);
        b.setOnClickListener(action);
        return b;
    }

    private void paint(Button b, int color) { ((GradientDrawable) ((RippleDrawable) b.getBackground()).getDrawable(0)).setColor(getColor(color)); }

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
        scan = add(list, button("", R.color.accent, R.color.accent_ink, v -> startActivityForResult(new Intent(this, ScanActivity.class), SCAN)), WRAP, dp(12));

        LinearLayout card = add(list, column(), WRAP, dp(28));
        card.setPadding(dp(20), dp(18), dp(20), dp(20));
        card.setBackground(box(R.color.raised, 24));
        add(card, label(19, R.color.ink, true), WRAP, 0).setText("Steuerung vom PC");
        controlText = add(card, label(15.5f, R.color.soft, false), WRAP, dp(4));
        allow = add(card, button("Erlauben", R.color.ground, R.color.ink, v -> allowControl()), WRAP, dp(14));
        LinearLayout soundCard = add(list, column(), WRAP, dp(14));
        sound = soundCard;
        soundCard.setPadding(dp(20), dp(18), dp(20), dp(20));
        soundCard.setBackground(box(R.color.raised, 24));
        add(soundCard, label(19, R.color.ink, true), WRAP, 0).setText("Ton am PC");
        add(soundCard, label(15.5f, R.color.soft, false), WRAP, dp(4)).setText("Android nennt das „Audio aufnehmen“. Die App überträgt nur, was andere Apps abspielen, nie das Mikrofon.");
        add(soundCard, button("Erlauben", R.color.ground, R.color.ink, v -> requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, SOUND)), WRAP, dp(14));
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
        sound.setVisibility(hasSound() ? View.GONE : View.VISIBLE);
        title.setText(connecting ? "Verbindet sich" : on ? "Mit " + pc + " verbunden" : trouble != null ? "Nicht verbunden" : known ? "Bereit zum Verbinden" : "Noch kein PC");
        text.setText(connecting ? "Das dauert nur einen Moment."
            : on ? "Dein Bildschirm ist auf dem PC zu sehen."
            : trouble != null ? trouble
            : known ? "Tippe auf Verbinden, dann erscheint dieses Handy auf " + pc + ". Android fragt jedes Mal, ob es den Bildschirm übertragen darf."
            : "Öffne PhoneDesk auf dem PC, wähle „Echtes Handy“ und scanne den Code hier.");
        boolean first = !known;
        scan.setVisibility(on || connecting ? View.GONE : View.VISIBLE);
        scan.setText(first ? "Code scannen" : "Neuen Code scannen");
        scan.setTextColor(getColor(first ? R.color.accent_ink : R.color.ink));
        paint(scan, first ? R.color.accent : R.color.raised);
        connect.setVisibility(known ? View.VISIBLE : View.GONE);
        connect.setEnabled(!connecting);
        connect.setAlpha(connecting ? .5f : 1);
        connect.setText(on ? "Trennen" : "Verbinden");
        controlText.setText(allowed ? "Erlaubt. Dein PC kann tippen, wischen und schreiben, solange die Verbindung steht." : "Noch nicht erlaubt. Bis dahin kannst du am PC nur zuschauen.");
        allow.setVisibility(allowed ? View.GONE : View.VISIBLE);
        forget.setVisibility(known && !on && !connecting ? View.VISIBLE : View.GONE);
    }
}
