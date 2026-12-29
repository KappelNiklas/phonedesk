package de.niki1909.phoneemulator.handy;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.UUID;

/** Remembers the PC this phone belongs to. */
final class Store {
    private final SharedPreferences prefs;

    Store(Context context) { prefs = context.getSharedPreferences("pc", Context.MODE_PRIVATE); }

    /** A random name for this phone, so that the PC recognises it. */
    String id() {
        String id = prefs.getString("id", null);
        if (id == null) prefs.edit().putString("id", id = UUID.randomUUID().toString().replace("-", "").substring(0, 16)).apply();
        return id;
    }

    static boolean complete(Uri link) {
        String port = link.getQueryParameter("p"), print = link.getQueryParameter("f");
        return link.getQueryParameter("h") != null && port != null && port.matches("\\d{2,5}") && print != null && print.matches("[0-9a-f]{64}") && link.getQueryParameter("s") != null;
    }

    /** Takes over the link from the pairing page. Returns false when something is missing. */
    boolean pair(Uri link) {
        if (!complete(link)) return false;
        prefs.edit().putString("hosts", link.getQueryParameter("h")).putInt("port", Integer.parseInt(link.getQueryParameter("p")))
            .putString("print", link.getQueryParameter("f")).putString("secret", link.getQueryParameter("s")).remove("token").remove("name").apply();
        return true;
    }

    void paired(String token) { prefs.edit().putString("token", token).remove("secret").apply(); }
    /** Tries this address first from now on. */
    void reached(String address) {
        Set<String> all = new LinkedHashSet<>();
        all.add(address);
        all.addAll(Arrays.asList(hosts()));
        prefs.edit().putString("hosts", String.join(",", all)).apply();
    }
    void name(String name) { prefs.edit().putString("name", name).apply(); }
    void forget() { prefs.edit().remove("hosts").remove("port").remove("print").remove("secret").remove("token").remove("name").apply(); }

    boolean known() { return prefs.contains("print"); }
    String[] hosts() { return prefs.getString("hosts", "").split(","); }
    int port() { return prefs.getInt("port", 0); }
    String print() { return prefs.getString("print", ""); }
    String secret() { return prefs.getString("secret", null); }
    String token() { return prefs.getString("token", null); }
    String name() { return prefs.getString("name", "deinem PC"); }
}
