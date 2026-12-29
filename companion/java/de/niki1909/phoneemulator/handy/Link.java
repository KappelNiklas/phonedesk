package de.niki1909.phoneemulator.handy;

import android.content.Context;
import android.graphics.Point;
import android.hardware.display.DisplayManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.provider.Settings;
import android.util.DisplayMetrics;
import android.view.Display;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The encrypted connection to the PC. Every packet is one byte type, four bytes length and the content.
 * Types: 1 JSON, 2 picture (first byte 1 for a key frame), 3 sound (48 kHz, stereo, 16 bit), 4 piece of a file.
 */
final class Link {
    static final int JSON = 1, VIDEO = 2, AUDIO = 3, FILE = 4;
    static final int PROTOCOL = 1;
    private static final String LOST = "Die Verbindung zum PC ist abgerissen.";

    interface Receiver {
        void message(String type, JSONObject message);
        void file(byte[] piece);
        void closed(String reason);
    }

    /** Carries a text for the user. */
    static final class Refused extends IOException { Refused(String text) { super(text); } }

    static volatile Link current;

    private final SSLSocket socket;
    private volatile boolean leaving;
    private final DataInputStream in;
    private final DataOutputStream out;
    private final HandlerThread thread = new HandlerThread("send");
    private final Handler sender;
    private boolean closed;
    volatile Receiver receiver;

    private Link(SSLSocket socket) throws IOException {
        this.socket = socket;
        in = new DataInputStream(new BufferedInputStream(socket.getInputStream(), 1 << 16));
        out = new DataOutputStream(new BufferedOutputStream(socket.getOutputStream(), 1 << 16));
        thread.start();
        sender = new Handler(thread.getLooper());
    }

    /** Connects and introduces this phone. Blocks, so never call it on the main thread. */
    static Link open(Context context, Store store) throws IOException {
        IOException last = new IOException("no address");
        for (String host : store.hosts()) {
            Socket plain = new Socket();
            Link link = null;
            try {
                plain.connect(new InetSocketAddress(host, store.port()), 3000);
                plain.setTcpNoDelay(true);
                // The name does not matter, because the certificate is recognised by its fingerprint.
                SSLSocket socket = (SSLSocket) tls(store.print()).getSocketFactory().createSocket(plain, "pc", store.port(), true);
                socket.setSoTimeout(12_000);
                socket.startHandshake();
                link = new Link(socket);
                link.introduce(context, store);
                store.reached(plain.getInetAddress().getHostAddress());
                return link;
            } catch (IOException | GeneralSecurityException | JSONException e) {
                if (link != null) link.thread.quitSafely();
                plain.close();
                if (e instanceof Refused) throw (Refused) e;
                last = new IOException(e);
            }
        }
        throw last;
    }

    /** Accepts exactly the one certificate whose fingerprint was in the code on the PC. */
    private static SSLContext tls(String print) throws GeneralSecurityException {
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(null, new TrustManager[] { new X509TrustManager() {
            @Override public void checkClientTrusted(X509Certificate[] chain, String type) throws CertificateException { throw new CertificateException(); }
            @Override public void checkServerTrusted(X509Certificate[] chain, String type) throws CertificateException {
                StringBuilder hex = new StringBuilder();
                try {
                    for (byte b : MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded())) hex.append(String.format("%02x", b));
                } catch (GeneralSecurityException e) { throw new CertificateException(e); }
                if (!hex.toString().equals(print)) throw new CertificateException("This is a different PC");
            }
            @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        } }, null);
        return context;
    }

    private void introduce(Context context, Store store) throws IOException, JSONException {
        String name = Settings.Global.getString(context.getContentResolver(), Settings.Global.DEVICE_NAME);
        Point size = screen(context);
        JSONObject hello = new JSONObject().put("type", "hello").put("protocol", PROTOCOL).put("id", store.id())
            .put("name", name == null || name.isEmpty() ? Build.MODEL : name).put("android", Build.VERSION.RELEASE)
            .put("width", size.x).put("height", size.y);
        if (store.token() != null) hello.put("token", store.token()); else hello.put("secret", store.secret());
        write(JSON, hello.toString().getBytes(StandardCharsets.UTF_8));
        int type = in.readUnsignedByte();
        byte[] body = content();
        JSONObject answer = new JSONObject(type == JSON ? new String(body, StandardCharsets.UTF_8) : "{}");
        if (!"welcome".equals(answer.optString("type"))) throw new Refused(answer.optString("text", "Der PC hat die Verbindung abgelehnt."));
        if (answer.has("token")) store.paired(answer.getString("token"));
        store.name(answer.optString("pc", "PC"));
    }

    /** Size of the whole screen the way it is held right now. */
    @SuppressWarnings("deprecation")
    static Point screen(Context context) {
        DisplayMetrics m = new DisplayMetrics();
        context.getSystemService(DisplayManager.class).getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(m);
        return new Point(m.widthPixels, m.heightPixels);
    }

    private byte[] content() throws IOException {
        int length = in.readInt();
        if (length < 0 || length > 1 << 21) throw new IOException("bad length");
        byte[] body = new byte[length];
        in.readFully(body);
        return body;
    }

    void listen() {
        new Thread(() -> {
            String reason = null;
            try {
                while (true) {
                    int type = in.readUnsignedByte();
                    byte[] body = content();
                    Receiver r = receiver;
                    if (type == FILE && r != null) r.file(body);
                    if (type != JSON) continue;
                    JSONObject m = new JSONObject(new String(body, StandardCharsets.UTF_8));
                    String kind = m.optString("type");
                    if (kind.equals("ping")) send(new JSONObject().put("type", "pong"));
                    else if (kind.equals("bye")) break;
                    else if (r != null) r.message(kind, m);
                }
            } catch (IOException | JSONException e) { if (!leaving) reason = LOST; }
            finish(reason);
        }, "receive").start();
    }

    /** Can be called from any thread. */
    void send(JSONObject message) {
        sender.post(() -> { try { write(JSON, message.toString().getBytes(StandardCharsets.UTF_8)); } catch (IOException e) { finish(LOST); } });
    }

    /** Sends a message with the given names and values if there is a connection. */
    static void tell(String type, Object... pairs) {
        Link link = current;
        if (link == null) return;
        try {
            JSONObject m = new JSONObject().put("type", type);
            for (int i = 0; i < pairs.length; i += 2) m.put((String) pairs[i], pairs[i + 1]);
            link.send(m);
        } catch (JSONException e) { throw new IllegalArgumentException(e); }
    }

    /** Blocks while the network is slow, which makes the encoder skip pictures instead of piling them up. */
    void write(int type, byte[]... parts) throws IOException {
        synchronized (out) {
            int length = 0;
            for (byte[] part : parts) length += part.length;
            out.writeByte(type);
            out.writeInt(length);
            for (byte[] part : parts) out.write(part);
            out.flush();
        }
    }

    /** Says goodbye first, so that the PC knows it was on purpose. */
    void close() {
        leaving = true;
        tell("bye");
        sender.postDelayed(() -> finish(null), 200);
    }

    private void finish(String reason) {
        synchronized (this) {
            if (closed) return;
            closed = true;
        }
        if (current == this) current = null;
        try { socket.close(); } catch (IOException e) { /* already gone */ }
        thread.quitSafely();
        Receiver r = receiver;
        if (r != null) r.closed(reason); else MainActivity.changed();
    }
}
