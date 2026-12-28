package de.niki1909.phoneemulator.handy;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.accessibilityservice.GestureDescription.StrokeDescription;
import android.accessibilityservice.InputMethod;
import android.annotation.TargetApi;
import android.graphics.Path;
import android.graphics.Point;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.KeyEvent;
import android.view.ViewConfiguration;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.SurroundingText;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Plays the touches and keys from the PC. Everything here runs on the main thread. */
public class ControlService extends AccessibilityService {
    static volatile ControlService instance;

    @Override protected void onServiceConnected() { instance = this; Link.tell("control", "on", true); MainActivity.changed(); }
    @Override public void onDestroy() { instance = null; Link.tell("control", "on", false); MainActivity.changed(); super.onDestroy(); }
    @Override public void onAccessibilityEvent(AccessibilityEvent event) { }
    @Override public void onInterrupt() { }

    /* ---------- touch ---------- */

    /** A finger that follows the mouse. It is played as a chain of short strokes that continue each other. */
    private static final class Finger {
        float x, y, atX, atY;
        boolean up, lost, sliding, slow;
        StrokeDescription stroke;
        boolean behind() { return x != atX || y != atY; }
    }

    private static final long STEP = 12, SLOW = 30;
    private final Map<Integer, Finger> fingers = new LinkedHashMap<>();
    private final List<JSONObject> waiting = new ArrayList<>();
    private boolean playing;

    /** Positions go from 0 to 1. */
    void touch(JSONArray touches) throws JSONException {
        Point size = Link.screen(this);
        for (int i = 0; i < touches.length(); i++) {
            JSONObject t = touches.getJSONObject(i);
            int id = t.getInt("id");
            Finger f = fingers.get(id);
            boolean down = t.getBoolean("down");
            if (f != null && f.lost) { if (!down) fingers.remove(id); continue; }
            // A new touch has to wait until the finger with the same number is lifted.
            if (f != null && f.up) { if (down || !waiting.isEmpty()) waiting.add(t); continue; }
            if (f == null) {
                if (!down || fingers.size() >= GestureDescription.getMaxStrokeCount()) continue;
                fingers.put(id, f = new Finger());
            }
            f.x = (float) Math.max(0, Math.min(size.x - 1, t.getDouble("x") * size.x));
            f.y = (float) Math.max(0, Math.min(size.y - 1, t.getDouble("y") * size.y));
            f.up = !down;
        }
        play();
    }

    private void play() {
        if (playing) return;
        boolean needed = false;
        long time = STEP;
        for (Finger f : fingers.values()) {
            if (f.lost) continue;
            needed |= f.stroke == null || f.behind() || f.up;
            if (f.slow && f.behind()) time = SLOW;
        }
        // Android cancels a gesture in which nothing happens.
        if (!needed) return;
        GestureDescription.Builder gesture = new GestureDescription.Builder();
        List<Finger> lifted = new ArrayList<>();
        float slop = ViewConfiguration.get(this).getScaledTouchSlop();
        for (Finger f : fingers.values()) {
            if (f.lost) continue;
            if (f.stroke == null) { f.atX = f.x; f.atY = f.y; }
            float dx = f.x - f.atX, dy = f.y - f.atY, far = (float) Math.hypot(dx, dy), part = 1;
            // Apps swallow the movement that tells them a finger is sliding. So a big jump starts with a small and a slow
            // one. That keeps the rest out of the same frame, in which Android would merge everything into one jump.
            if (f.slow) { f.slow = false; part = Math.min(1, slop / far); }
            else if (!f.sliding && far > slop) { f.sliding = true; part = Math.min(1, 1.5f * slop / far); f.slow = part < 1; }
            boolean there = part == 1, last = f.up && there;
            Path path = new Path();
            path.moveTo(f.atX, f.atY);
            f.atX = there ? f.x : f.atX + dx * part;
            f.atY = there ? f.y : f.atY + dy * part;
            path.lineTo(f.atX, f.atY);
            f.stroke = f.stroke == null ? new StrokeDescription(path, 0, time, !last) : f.stroke.continueStroke(path, 0, time, !last);
            if (last) lifted.add(f);
            gesture.addStroke(f.stroke);
        }
        playing = dispatchGesture(gesture.build(), new GestureResultCallback() {
            @Override public void onCompleted(GestureDescription g) { played(lifted); }
            // Someone touched the phone itself. Starting over in the middle of a movement would tap somewhere by accident.
            @Override public void onCancelled(GestureDescription g) {
                fingers.values().removeIf(f -> f.up);
                for (Finger f : fingers.values()) f.lost = true;
                played(lifted);
            }
        }, null);
        if (!playing) { fingers.clear(); waiting.clear(); }
    }

    private void played(List<Finger> lifted) {
        playing = false;
        fingers.values().removeAll(lifted);
        if (waiting.isEmpty()) { play(); return; }
        // One by one, so that a quick second tap keeps its own down and up.
        JSONArray next = new JSONArray();
        next.put(waiting.remove(0));
        List<JSONObject> rest = new ArrayList<>(waiting);
        waiting.clear();
        try { touch(next); } catch (JSONException e) { /* was valid before */ }
        for (JSONObject t : rest) try { touch(new JSONArray().put(t)); } catch (JSONException e) { /* was valid before */ }
    }

    /** Lets go of everything when the connection ends. */
    void release() {
        waiting.clear();
        fingers.values().removeIf(f -> f.lost);
        for (Finger f : fingers.values()) f.up = true;
        play();
    }

    /* ---------- keys and text ---------- */

    void key(String key) {
        switch (key) {
            case "GoBack": performGlobalAction(GLOBAL_ACTION_BACK); return;
            case "GoHome": performGlobalAction(GLOBAL_ACTION_HOME); return;
            case "AppSwitch": performGlobalAction(GLOBAL_ACTION_RECENTS); return;
            case "Power": performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN); return;
            default:
        }
        if (Build.VERSION.SDK_INT >= 33) { type(field -> keyboard(field, key)); return; }
        if (key.equals("Backspace")) edit("", 1);
        else if (key.equals("Enter")) {
            AccessibilityNodeInfo field = findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
            if (field != null && field.isMultiLine()) edit("\n", 0);
            else if (field != null && Build.VERSION.SDK_INT >= 30) field.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId());
        }
    }

    @TargetApi(33)
    private void keyboard(InputMethod.AccessibilityInputConnection field, String key) {
        int code;
        switch (key) {
            case "Enter": code = KeyEvent.KEYCODE_ENTER; break;
            case "Backspace": code = KeyEvent.KEYCODE_DEL; break;
            case "Delete": code = KeyEvent.KEYCODE_FORWARD_DEL; break;
            case "Tab": code = KeyEvent.KEYCODE_TAB; break;
            case "ArrowLeft": code = KeyEvent.KEYCODE_DPAD_LEFT; break;
            case "ArrowRight": code = KeyEvent.KEYCODE_DPAD_RIGHT; break;
            case "ArrowUp": code = KeyEvent.KEYCODE_DPAD_UP; break;
            case "ArrowDown": code = KeyEvent.KEYCODE_DPAD_DOWN; break;
            case "Home": code = KeyEvent.KEYCODE_MOVE_HOME; break;
            case "End": code = KeyEvent.KEYCODE_MOVE_END; break;
            case "PageUp": code = KeyEvent.KEYCODE_PAGE_UP; break;
            case "PageDown": code = KeyEvent.KEYCODE_PAGE_DOWN; break;
            default: return;
        }
        if (code == KeyEvent.KEYCODE_ENTER) {
            // Search and login fields expect their own button instead of a line break.
            EditorInfo info = getInputMethod().getCurrentInputEditorInfo();
            int options = info == null ? 0 : info.imeOptions, action = options & EditorInfo.IME_MASK_ACTION;
            if ((options & EditorInfo.IME_FLAG_NO_ENTER_ACTION) == 0 && action > EditorInfo.IME_ACTION_NONE) { field.performEditorAction(action); return; }
        }
        field.sendKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, code));
        field.sendKeyEvent(new KeyEvent(KeyEvent.ACTION_UP, code));
    }

    private static final long PATIENCE = 300, PACE = 30;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ArrayDeque<Consumer<InputMethod.AccessibilityInputConnection>> typing = new ArrayDeque<>();
    private final Runnable typeNext = this::typeNext;
    private long since, typed;
    private Object silent; // a field that never answers
    private StringBuilder last; // text at the end of the queue, it still takes more

    private void type(Consumer<InputMethod.AccessibilityInputConnection> job) {
        last = null;
        enqueue(job);
    }

    private void enqueue(Consumer<InputMethod.AccessibilityInputConnection> job) {
        typing.add(job);
        if (typing.size() > 1) return;
        since = SystemClock.uptimeMillis();
        typeNext();
    }

    /**
     * Some apps restart their field after a change. What arrives meanwhile gets lost or lands in front of the text.
     * So every change gets a moment, and the field has to answer before the next one.
     */
    @TargetApi(33)
    private void typeNext() {
        while (!typing.isEmpty()) {
            long pause = typed + PACE - SystemClock.uptimeMillis();
            if (pause > 0) { main.postDelayed(typeNext, pause); return; }
            InputMethod method = getInputMethod();
            InputMethod.AccessibilityInputConnection field = method == null ? null : method.getCurrentInputConnection();
            if (field == null || field != silent && field.getSurroundingText(1, 1, 0) == null) {
                if (SystemClock.uptimeMillis() - since < PATIENCE) { main.postDelayed(typeNext, 15); return; }
                if (field == null) { typing.clear(); last = null; return; }
                silent = field;
            }
            typing.remove().accept(field);
            since = typed = SystemClock.uptimeMillis();
        }
    }

    void text(String text) {
        if (Build.VERSION.SDK_INT < 33) { edit(text, 0); return; }
        if (last != null) { last.append(text); return; }
        StringBuilder all = last = new StringBuilder(text);
        enqueue(field -> { if (last == all) last = null; field.commitText(all.toString(), 1, null); });
    }

    /** Ctrl plus a letter. Copied text goes to the PC as well. */
    void shortcut(String letter) {
        if (Build.VERSION.SDK_INT >= 33) type(field -> shortcut(field, letter));
    }

    @TargetApi(33)
    private static void shortcut(InputMethod.AccessibilityInputConnection field, String letter) {
        if (letter.equals("c") || letter.equals("x")) {
            SurroundingText around = field.getSurroundingText(20_000, 20_000, 0);
            if (around != null && around.getSelectionStart() != around.getSelectionEnd()) {
                int a = Math.min(around.getSelectionStart(), around.getSelectionEnd()), b = Math.max(around.getSelectionStart(), around.getSelectionEnd());
                Link.tell("clipboard", "text", around.getText().subSequence(a, b).toString());
            }
        }
        switch (letter) {
            case "a": field.performContextMenuAction(android.R.id.selectAll); break;
            case "c": field.performContextMenuAction(android.R.id.copy); break;
            case "x": field.performContextMenuAction(android.R.id.cut); break;
            case "z": field.performContextMenuAction(android.R.id.undo); break;
            case "y": field.performContextMenuAction(android.R.id.redo); break;
            default:
        }
    }

    /** Replaces the selection in the focused field, or removes characters in front of it. */
    private void edit(String text, int remove) {
        AccessibilityNodeInfo field = findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        if (field == null || !field.isEditable()) return;
        CharSequence now = field.isShowingHintText() || field.getText() == null ? "" : field.getText();
        int a = field.getTextSelectionStart(), b = field.getTextSelectionEnd();
        if (a < 0 || b < 0 || a > now.length() || b > now.length()) a = b = now.length();
        int from = Math.min(a, b), to = Math.max(a, b);
        if (from == to) from = Math.max(0, from - remove);
        Bundle value = new Bundle();
        value.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, now.subSequence(0, from) + text + now.subSequence(to, now.length()));
        field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, value);
        Bundle cursor = new Bundle();
        cursor.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, from + text.length());
        cursor.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, from + text.length());
        field.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, cursor);
    }
}
