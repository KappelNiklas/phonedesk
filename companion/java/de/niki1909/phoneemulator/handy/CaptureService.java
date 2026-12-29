package de.niki1909.phoneemulator.handy;

import android.Manifest;
import android.app.Activity;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.Point;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.AudioRecord;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.Process;
import android.provider.MediaStore;
import android.view.Surface;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.util.Arrays;
import org.json.JSONException;
import org.json.JSONObject;

/** Films the screen while the connection lasts and passes on what the PC sends. */
public class CaptureService extends Service implements Link.Receiver {
    static final String STOP = "stop";
    static volatile boolean running;
    static CaptureService instance;
    /** Shown in the app after the connection ended by itself. */
    static volatile String trouble;

    private final Handler main = new Handler(Looper.getMainLooper());
    private HandlerThread thread;
    private Handler video;
    private Link link;
    private MediaProjection projection;
    private VirtualDisplay display;
    private volatile MediaCodec encoder;
    private Surface surface;
    private Point shown;
    private boolean locked;
    private PowerManager power;
    private PowerManager.WakeLock awake;
    private final BroadcastReceiver screen = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) { tellPower(); }
    };

    @Override public IBinder onBind(Intent intent) { return null; }

    @SuppressWarnings("deprecation")
    @Override public int onStartCommand(Intent intent, int flags, int id) {
        if (STOP.equals(intent.getAction())) { if (link != null) link.close(); else stopSelf(); return START_NOT_STICKY; }
        startForeground(1, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        if (running) return START_NOT_STICKY;
        link = Link.current;
        if (link == null) { stopSelf(); return START_NOT_STICKY; }
        running = true;
        trouble = null;
        link.receiver = this;
        thread = new HandlerThread("video");
        thread.start();
        video = new Handler(thread.getLooper());
        projection = getSystemService(MediaProjectionManager.class).getMediaProjection(Activity.RESULT_OK, intent.getParcelableExtra("consent"));
        projection.registerCallback(new MediaProjection.Callback() {
            // Newer versions of Android also stop when the phone gets locked.
            @Override public void onStop() {
                locked = getSystemService(KeyguardManager.class).isKeyguardLocked();
                if (locked) Link.tell("trouble", "text", "Das Handy wurde gesperrt. Entsperre es und tippe dort in der App auf Verbinden.");
                link.close();
            }
        }, main);
        power = getSystemService(PowerManager.class);
        awake = power.newWakeLock(PowerManager.SCREEN_DIM_WAKE_LOCK, "PhoneDesk:screen");
        awake.acquire();
        IntentFilter switched = new IntentFilter(Intent.ACTION_SCREEN_OFF);
        switched.addAction(Intent.ACTION_SCREEN_ON);
        registerReceiver(screen, switched);
        getSystemService(DisplayManager.class).registerDisplayListener(turned, video);
        video.post(this::film);
        instance = this;
        listen();
        MainActivity.changed();
        return START_NOT_STICKY;
    }

    private Notification notification() {
        getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel("link", "Verbindung", NotificationManager.IMPORTANCE_LOW));
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, CaptureService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, "link").setSmallIcon(R.drawable.note).setColor(getColor(R.color.accent))
            .setContentTitle("Mit " + new Store(this).name() + " verbunden").setContentText("Dein Bildschirm ist auf dem PC zu sehen.")
            .setContentIntent(open).setOngoing(true).addAction(new Notification.Action.Builder(null, "Trennen", stop).build()).build();
    }

    /* ---------- picture, runs on the video thread ---------- */

    private final DisplayManager.DisplayListener turned = new DisplayManager.DisplayListener() {
        @Override public void onDisplayAdded(int id) { }
        @Override public void onDisplayRemoved(int id) { }
        @Override public void onDisplayChanged(int id) { if (id == 0 && encoder != null && !shown.equals(Link.screen(CaptureService.this))) film(); }
    };

    /** Starts the encoder in the size of the screen, again after every turn. */
    private void film() {
        MediaCodec previous = encoder;
        Surface old = surface;
        shown = Link.screen(this);
        boolean works = false;
        for (int longest : new int[] { 1920, 1280, 960 }) {
            float scale = Math.min(1, longest / (float) Math.max(shown.x, shown.y));
            try {
                encode(Math.round(shown.x * scale), Math.round(shown.y * scale));
                works = true;
                break;
            } catch (IOException | IllegalArgumentException | IllegalStateException e) { /* too big for this phone */ }
        }
        if (!works) { Link.tell("trouble", "text", "Das Handy kann seinen Bildschirm nicht übertragen."); link.close(); return; }
        if (previous != null) { release(previous); old.release(); }
        Link.tell("size", "width", shown.x, "height", shown.y, "control", ControlService.instance != null);
    }

    private void encode(int width, int height) throws IOException {
        MediaCodec codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
        try {
            MediaCodecInfo.VideoCapabilities can = codec.getCodecInfo().getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_AVC).getVideoCapabilities();
            width -= width % can.getWidthAlignment();
            height -= height % can.getHeightAlignment();
            MediaFormat format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height);
            format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
            format.setInteger(MediaFormat.KEY_BIT_RATE, 10_000_000);
            format.setInteger(MediaFormat.KEY_FRAME_RATE, 60);
            format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 20);
            format.setInteger(MediaFormat.KEY_PRIORITY, 0);
            format.setInteger(MediaFormat.KEY_LATENCY, 1);
            format.setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0);
            // Tells the PC how to read the colours. Otherwise it has to guess and they come out slightly off.
            format.setInteger(MediaFormat.KEY_COLOR_STANDARD, MediaFormat.COLOR_STANDARD_BT709);
            format.setInteger(MediaFormat.KEY_COLOR_RANGE, MediaFormat.COLOR_RANGE_LIMITED);
            format.setInteger(MediaFormat.KEY_COLOR_TRANSFER, MediaFormat.COLOR_TRANSFER_SDR_VIDEO);
            // A still screen sends nothing. Repeating it pushes the last picture out of encoder and decoder.
            format.setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 100_000);
            codec.setCallback(new MediaCodec.Callback() {
                private byte[] header = new byte[0];
                @Override public void onInputBufferAvailable(MediaCodec c, int index) { }
                @Override public void onOutputFormatChanged(MediaCodec c, MediaFormat f) { }
                @Override public void onError(MediaCodec c, MediaCodec.CodecException e) { if (c == encoder) link.close(); }
                @Override public void onOutputBufferAvailable(MediaCodec c, int index, MediaCodec.BufferInfo info) {
                    if (c != encoder) return;
                    ByteBuffer buffer = c.getOutputBuffer(index);
                    byte[] data = new byte[info.size];
                    buffer.position(info.offset);
                    buffer.get(data);
                    c.releaseOutputBuffer(index, false);
                    if ((info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) { header = data; return; }
                    if (data.length == 0) return;
                    boolean key = (info.flags & MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0;
                    // Each key frame carries the decoder settings, so the PC can start with any of them.
                    try { link.write(Link.VIDEO, new byte[] { (byte) (key ? 1 : 0) }, key ? header : new byte[0], data); } catch (IOException e) { /* the reader notices as well */ }
                }
            }, video);
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            Surface target = codec.createInputSurface();
            codec.start();
            encoder = codec;
            surface = target;
            int density = getResources().getConfiguration().densityDpi;
            if (display == null) display = projection.createVirtualDisplay("PhoneDesk", width, height, density, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, target, null, video);
            // The surface first: Android fits the picture into the surface it finds at the moment of the resize.
            else { display.setSurface(target); display.resize(width, height, density); }
        } catch (IllegalArgumentException | IllegalStateException e) { codec.release(); throw e; }
    }

    private static void release(MediaCodec codec) {
        try { codec.stop(); } catch (IllegalStateException e) { /* had already failed */ }
        codec.release();
    }

    /* ---------- sound ---------- */

    private AudioRecord recorder;
    private boolean muted;
    private int before = -1; // volume to go back to where muting alone did not work

    /** Passes on what the apps play. Runs again once the permission is there. Everything but the reading runs on the main thread. */
    void listen() {
        if (recorder != null || checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return;
        AudioRecord record;
        try {
            record = new AudioRecord.Builder()
                .setAudioPlaybackCaptureConfig(new AudioPlaybackCaptureConfiguration.Builder(projection)
                    .addMatchingUsage(AudioAttributes.USAGE_MEDIA).addMatchingUsage(AudioAttributes.USAGE_GAME).addMatchingUsage(AudioAttributes.USAGE_UNKNOWN).build())
                .setAudioFormat(new AudioFormat.Builder().setSampleRate(48_000).setChannelMask(AudioFormat.CHANNEL_IN_STEREO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                .setBufferSizeInBytes(38_400).build();
            record.startRecording();
        } catch (RuntimeException e) { return; } // this phone cannot do it, the picture works anyway
        if (record.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) { record.release(); return; }
        recorder = record;
        mute(true);
        Link.tell("sound", "on", true);
        new Thread(() -> {
            Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO);
            byte[] piece = new byte[1920]; // 10 ms
            try {
                for (int i = 0; running; i++) {
                    if (i % 10 == 0) mute(true); // the volume keys of the phone and other apps can undo it at any time
                    int n = record.read(piece, 0, piece.length);
                    if (n < 0) break;
                    boolean silent = true;
                    for (int b = 0; b < n && silent; b++) silent = piece[b] == 0;
                    if (!silent) link.write(Link.AUDIO, n == piece.length ? piece : Arrays.copyOf(piece, n));
                }
            } catch (IOException e) { /* the reader notices as well */ }
            record.release();
        }, "sound").start();
    }

    /** The sound should not come out of phone and PC. Capturing does not depend on the volume. */
    private synchronized void mute(boolean on) {
        AudioManager audio = getSystemService(AudioManager.class);
        int music = AudioManager.STREAM_MUSIC;
        try {
            if (on) {
                if (!running || silent(audio)) return;
                muted = true;
                int volume = audio.getStreamVolume(music);
                audio.adjustStreamVolume(music, AudioManager.ADJUST_MUTE, 0);
                if (silent(audio)) return;
                if (before < 0) before = volume;
                audio.setStreamVolume(music, 0, 0);
            } else if (muted) {
                audio.adjustStreamVolume(music, AudioManager.ADJUST_UNMUTE, 0);
                if (before >= 0) audio.setStreamVolume(music, before, 0);
                muted = false;
            }
        } catch (SecurityException e) { /* do not disturb is on */ }
    }

    private static boolean silent(AudioManager audio) { return audio.isStreamMute(AudioManager.STREAM_MUSIC) || audio.getStreamVolume(AudioManager.STREAM_MUSIC) == 0; }

    /* ---------- messages from the PC ---------- */

    @Override public void message(String type, JSONObject m) {
        if (type.equals("sync")) { video.post(this::keyFrame); tellPower(); }
        else if (type.equals("file")) openFile(m.optString("name", "Datei"));
        else if (type.equals("file-end")) closeFile(null);
        else main.post(() -> { try { play(type, m); } catch (JSONException e) { /* a broken message must not end the connection */ } });
    }

    private void keyFrame() {
        if (encoder == null) return;
        Bundle now = new Bundle();
        now.putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0);
        encoder.setParameters(now);
    }

    private void tellPower() { Link.tell("power", "on", power.isInteractive()); }

    @SuppressWarnings("deprecation")
    private void wake() {
        power.newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP, "PhoneDesk:wake").acquire(1000);
    }

    private void play(String type, JSONObject m) throws JSONException {
        String key = m.optString("key");
        if (key.equals("Power") && !power.isInteractive()) { wake(); return; }
        if (key.startsWith("AudioVolume")) {
            getSystemService(AudioManager.class).adjustStreamVolume(AudioManager.STREAM_MUSIC, key.endsWith("Up") ? AudioManager.ADJUST_RAISE : AudioManager.ADJUST_LOWER, AudioManager.FLAG_SHOW_UI);
            return;
        }
        ControlService control = ControlService.instance;
        if (control == null) return;
        if (type.equals("touch")) control.touch(m.getJSONArray("touches"));
        else if (type.equals("key")) control.key(key);
        else if (type.equals("text")) control.text(m.getString("text"));
        else if (type.equals("shortcut")) control.shortcut(m.getString("letter"));
    }

    /* ---------- files, land in the Downloads folder ---------- */

    private Uri file;
    private OutputStream target;

    private synchronized void openFile(String name) {
        dropFile();
        try {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, name);
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            file = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            target = getContentResolver().openOutputStream(file);
        } catch (IOException | RuntimeException e) { closeFile("Das Handy konnte die Datei nicht anlegen."); }
    }

    @Override public synchronized void file(byte[] piece) {
        if (target == null) return;
        try { target.write(piece); } catch (IOException e) { closeFile("Auf dem Handy ist zu wenig Speicher frei."); }
    }

    private synchronized void closeFile(String problem) {
        if (target == null && problem == null) return;
        try {
            if (target != null) target.close();
            target = null;
            if (problem == null) {
                ContentValues done = new ContentValues();
                done.put(MediaStore.Downloads.IS_PENDING, 0);
                getContentResolver().update(file, done, null, null);
                file = null;
            }
        } catch (IOException e) { problem = "Auf dem Handy ist zu wenig Speicher frei."; }
        dropFile();
        if (problem == null) Link.tell("file-done"); else Link.tell("file-done", "error", problem);
    }

    private synchronized void dropFile() {
        try { if (target != null) target.close(); } catch (IOException e) { /* goes away anyway */ }
        if (file != null) getContentResolver().delete(file, null, null);
        target = null;
        file = null;
    }

    /* ---------- end ---------- */

    @Override public void closed(String reason) {
        main.post(() -> { trouble = locked ? "Dein Handy wurde gesperrt, dabei beendet Android die Übertragung." : reason; stopSelf(); });
    }

    @Override public void onDestroy() {
        super.onDestroy();
        if (link == null) return;
        running = false;
        instance = null;
        mute(false);
        dropFile();
        if (ControlService.instance != null) ControlService.instance.release();
        unregisterReceiver(screen);
        getSystemService(DisplayManager.class).unregisterDisplayListener(turned);
        video.post(() -> {
            MediaCodec codec = encoder;
            encoder = null;
            if (display != null) display.release();
            if (codec != null) { release(codec); surface.release(); }
            projection.stop();
            thread.quitSafely();
        });
        if (awake.isHeld()) awake.release();
        MainActivity.changed();
    }
}
