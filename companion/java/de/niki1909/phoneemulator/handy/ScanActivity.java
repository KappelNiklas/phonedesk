package de.niki1909.phoneemulator.handy;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.ImageFormat;
import android.graphics.Insets;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.drawable.GradientDrawable;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.provider.Settings;
import android.util.Size;
import android.view.Gravity;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

/** Reads the code on the PC with the camera and hands its link to the MainActivity. Pictures are neither stored nor sent. */
public class ScanActivity extends Activity implements SurfaceHolder.Callback {
    private static final String LOOK = "Halte die Kamera auf den Code am PC.";

    private HandlerThread thread;
    private Handler work;
    private SurfaceView preview;
    private TextView text;
    private Button allow;
    private String id;
    private Size size;
    private boolean turned, ready, opening, asking, done;
    private CameraDevice camera;
    private ImageReader reader;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        thread = new HandlerThread("scan");
        thread.start();
        work = new Handler(thread.getLooper());
        choose();
        build();
        if (id == null) text.setText("Dieses Handy hat keine passende Kamera. Scanne den Code mit einer anderen Kamera-App.");
        else if (!allowed() && saved == null) ask();
    }

    @Override protected void onResume() { super.onResume(); show(); open(); }
    @Override protected void onDestroy() { super.onDestroy(); close(); thread.quitSafely(); }

    /* ---------- permission ---------- */

    private boolean allowed() { return checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED; }
    private void ask() { asking = true; requestPermissions(new String[] { Manifest.permission.CAMERA }, 1); }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) { asking = false; show(); open(); }

    private void show() {
        if (id == null) return;
        boolean missing = !allowed() && !asking;
        allow.setVisibility(missing ? View.VISIBLE : View.GONE);
        text.setText(missing ? "Zum Scannen braucht die App die Kamera." : LOOK);
    }

    private void allow() {
        // After two refusals Android does not ask any more.
        if (shouldShowRequestPermissionRationale(Manifest.permission.CAMERA)) ask();
        else startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
    }

    /* ---------- camera ---------- */

    /** Takes the camera on the back and the biggest picture up to Full HD that it can show and hand over at the same time. */
    private void choose() {
        try {
            CameraManager manager = getSystemService(CameraManager.class);
            for (String camera : manager.getCameraIdList()) {
                CameraCharacteristics can = manager.getCameraCharacteristics(camera);
                StreamConfigurationMap map = can.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
                Integer facing = can.get(CameraCharacteristics.LENS_FACING), angle = can.get(CameraCharacteristics.SENSOR_ORIENTATION);
                if (map == null || map.getOutputSizes(ImageFormat.YUV_420_888) == null) continue;
                boolean back = facing != null && facing == CameraCharacteristics.LENS_FACING_BACK;
                if (id != null && !back) continue;
                List<Size> shown = Arrays.asList(map.getOutputSizes(SurfaceHolder.class));
                Size best = null;
                for (Size s : map.getOutputSizes(ImageFormat.YUV_420_888)) {
                    if (s.getWidth() > 1920 || s.getHeight() > 1080 || !shown.contains(s)) continue;
                    if (best == null || s.getWidth() * s.getHeight() > best.getWidth() * best.getHeight()) best = s;
                }
                if (best == null) continue;
                id = camera;
                size = best;
                turned = ((angle == null ? 90 : angle) - rotation() * 90 + 360) % 180 != 0;
                if (back) return;
            }
        } catch (CameraAccessException | RuntimeException e) { /* counts as no camera */ }
    }

    @SuppressWarnings("deprecation")
    private int rotation() { return getWindowManager().getDefaultDisplay().getRotation(); }

    @Override public void surfaceCreated(SurfaceHolder holder) { }
    @Override public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        ready = width == size.getWidth() && height == size.getHeight();
        open();
    }
    @Override public void surfaceDestroyed(SurfaceHolder holder) { ready = false; close(); }

    @SuppressWarnings("deprecation")
    private void open() {
        if (!ready || opening || camera != null || done || !allowed()) return;
        opening = true;
        try {
            getSystemService(CameraManager.class).openCamera(id, new CameraDevice.StateCallback() {
                @Override public void onOpened(CameraDevice device) {
                    opening = false;
                    if (!ready || isDestroyed()) { device.close(); return; }
                    camera = device;
                    film();
                }
                @Override public void onDisconnected(CameraDevice device) { opening = false; device.close(); close(); }
                @Override public void onError(CameraDevice device, int error) { opening = false; device.close(); close(); fail(); }
            }, new Handler(getMainLooper()));
        } catch (CameraAccessException | RuntimeException e) { opening = false; fail(); }
    }

    @SuppressWarnings("deprecation")
    private void film() {
        try {
            CameraDevice device = camera;
            Surface screen = preview.getHolder().getSurface();
            reader = ImageReader.newInstance(size.getWidth(), size.getHeight(), ImageFormat.YUV_420_888, 2);
            reader.setOnImageAvailableListener(this::read, work);
            CaptureRequest.Builder request = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
            request.addTarget(screen);
            request.addTarget(reader.getSurface());
            request.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
            device.createCaptureSession(Arrays.asList(screen, reader.getSurface()), new CameraCaptureSession.StateCallback() {
                @Override public void onConfigured(CameraCaptureSession session) {
                    if (camera != device) return;
                    try { session.setRepeatingRequest(request.build(), null, work); } catch (CameraAccessException | IllegalStateException e) { fail(); }
                }
                @Override public void onConfigureFailed(CameraCaptureSession session) { if (camera == device) fail(); }
            }, new Handler(getMainLooper()));
        } catch (CameraAccessException | RuntimeException e) { close(); fail(); }
    }

    private void fail() { text.setText("Die Kamera lässt sich nicht öffnen. Schließe andere Apps, die sie benutzen, und versuche es noch einmal."); }

    private void close() {
        if (camera != null) camera.close();
        camera = null;
        ImageReader old = reader;
        reader = null;
        if (old != null) work.post(old::close); // not while a picture is being read
    }

    /* ---------- code ---------- */

    private final QRCodeReader codes = new QRCodeReader();
    private byte[] pixels = new byte[0];

    /** Only looks at the brightness. Runs on its own thread and skips the pictures it is too slow for. */
    private void read(ImageReader from) {
        String found;
        try (Image image = from.acquireLatestImage()) {
            if (image == null || done) return;
            Image.Plane bright = image.getPlanes()[0];
            ByteBuffer buffer = bright.getBuffer();
            int row = bright.getRowStride();
            if (pixels.length != row * image.getHeight()) pixels = new byte[row * image.getHeight()];
            buffer.get(pixels, 0, Math.min(buffer.remaining(), pixels.length));
            PlanarYUVLuminanceSource source = new PlanarYUVLuminanceSource(pixels, row, image.getHeight(), 0, 0, image.getWidth(), image.getHeight(), false);
            found = codes.decode(new BinaryBitmap(new HybridBinarizer(source)), Map.of(DecodeHintType.TRY_HARDER, true)).getText();
        } catch (ReaderException | IllegalStateException e) { return; } // no code in this picture, or the camera just closed
        runOnUiThread(() -> found(found));
    }

    /** The code holds the address of the pairing page. Everything for the connection stands behind its #. */
    private void found(String code) {
        if (done) return;
        String secret = Uri.parse(code).getEncodedFragment();
        Uri link = Uri.parse("phoneemulator://pair?" + secret);
        if (secret == null || !Store.complete(link)) { text.setText("Das ist ein anderer Code. Wähle am PC „Echtes Handy“, dann erscheint der richtige."); return; }
        done = true;
        setResult(RESULT_OK, new Intent().setData(link));
        finish();
    }

    /* ---------- screen ---------- */

    private int dp(float v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    private void build() {
        // The picture fills the whole screen, whatever sticks out is cut off.
        FrameLayout all = new FrameLayout(this) {
            @Override protected void onLayout(boolean changed, int l, int t, int r, int b) {
                super.onLayout(changed, l, t, r, b);
                if (preview == null) return;
                float w = turned ? size.getHeight() : size.getWidth(), h = turned ? size.getWidth() : size.getHeight();
                float scale = Math.max((r - l) / w, (b - t) / h);
                int x = Math.round(w * scale - (r - l)) / 2, y = Math.round(h * scale - (b - t)) / 2;
                preview.layout(-x, -y, r - l + x, b - t + y);
            }
        };
        all.setBackgroundColor(0xff000000);
        if (id != null) {
            preview = new SurfaceView(this);
            preview.getHolder().setFixedSize(size.getWidth(), size.getHeight());
            preview.getHolder().addCallback(this);
            all.addView(preview);
            all.addView(new Corners());
        }

        LinearLayout list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        list.setPadding(dp(20), dp(18), dp(20), dp(20));
        GradientDrawable shape = new GradientDrawable();
        shape.setCornerRadius(dp(24));
        shape.setColor(getColor(R.color.raised));
        list.setBackground(shape);
        text = new TextView(this);
        text.setTextSize(17);
        text.setTextColor(getColor(R.color.ink));
        text.setGravity(Gravity.CENTER);
        text.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        list.addView(text);
        allow = MainActivity.button(this, "Kamera erlauben", R.color.accent, R.color.accent_ink, v -> allow());
        Button cancel = MainActivity.button(this, "Abbrechen", R.color.ground, R.color.ink, v -> finish());
        for (Button b : new Button[] { allow, cancel }) {
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            p.topMargin = dp(14);
            list.addView(b, p);
        }
        allow.setVisibility(View.GONE);

        FrameLayout.LayoutParams p = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM);
        p.setMargins(dp(16), dp(16), dp(16), dp(16));
        all.addView(list, p);
        if (Build.VERSION.SDK_INT >= 30) list.setOnApplyWindowInsetsListener((v, insets) -> {
            Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            p.setMargins(dp(16) + i.left, dp(16), dp(16) + i.right, dp(16) + i.bottom);
            v.setLayoutParams(p);
            return insets;
        });
        setContentView(all);
    }

    /** Four corners that show where the code belongs. The whole picture is read all the same. */
    private final class Corners extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);

        Corners() {
            super(ScanActivity.this);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeCap(Paint.Cap.ROUND);
            paint.setStrokeWidth(dp(6));
            paint.setColor(0xffffffff);
            paint.setShadowLayer(dp(5), 0, 0, 0xb0000000); // keeps them visible on a white window
        }

        @Override protected void onDraw(Canvas canvas) {
            float half = Math.min(getWidth(), getHeight()) * .34f, r = dp(28), arm = dp(20);
            canvas.translate(getWidth() / 2f, getHeight() * .38f);
            for (int i = 0; i < 4; i++) {
                Path corner = new Path();
                corner.moveTo(-half, -half + r + arm);
                corner.arcTo(-half, -half, -half + 2 * r, -half + 2 * r, 180, 90, false);
                corner.lineTo(-half + r + arm, -half);
                canvas.drawPath(corner, paint);
                canvas.rotate(90);
            }
        }
    }
}
