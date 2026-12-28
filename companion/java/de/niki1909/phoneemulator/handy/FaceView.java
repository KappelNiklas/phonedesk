package de.niki1909.phoneemulator.handy;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.view.MotionEvent;
import android.view.View;

/** The face from the logo. It sleeps without a connection, and its eyes follow the finger when awake. */
final class FaceView extends View {
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private float lookX, lookY, toX, toY, open = .1f, toOpen = .1f;

    FaceView(Context context) {
        super(context);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
    }

    void awake(boolean on) { toOpen = on ? 1 : .1f; invalidate(); }

    void look(MotionEvent e) {
        boolean over = e.getAction() == MotionEvent.ACTION_UP || e.getAction() == MotionEvent.ACTION_CANCEL;
        int[] at = new int[2];
        getLocationOnScreen(at);
        float dx = e.getRawX() - at[0] - getWidth() / 2f, dy = e.getRawY() - at[1] - getHeight() / 2f;
        float reach = Math.max((float) Math.hypot(dx, dy), getWidth() * .4f);
        toX = over ? 0 : dx / reach;
        toY = over ? 0 : dy / reach;
        invalidate();
    }

    @Override protected void onDraw(Canvas canvas) {
        float w = getWidth(), h = getHeight(), unit = Math.min(w, h) / 10;
        lookX += (toX - lookX) * .25f;
        lookY += (toY - lookY) * .25f;
        open += (toOpen - open) * .25f;
        paint.setColor(getContext().getColor(R.color.accent));
        canvas.drawRoundRect(0, 0, w, h, unit * 1.4f, unit * 1.4f, paint);
        paint.setColor(0xffffffff);
        float half = unit * .85f, tall = unit * 1.7f * open;
        float x = w / 2 + lookX * unit * 1.4f * open, y = h / 2 + lookY * unit * open;
        for (int side = -1; side <= 1; side += 2) {
            float eye = x + side * unit * 1.6f;
            canvas.drawRoundRect(eye - half, y - tall, eye + half, y + tall, half, Math.min(half, tall), paint);
        }
        if (Math.abs(toX - lookX) + Math.abs(toY - lookY) + Math.abs(toOpen - open) > .01f) postInvalidateOnAnimation();
    }
}
