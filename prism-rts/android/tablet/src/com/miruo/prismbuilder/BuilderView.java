package com.miruo.prismbuilder;

import android.content.Context;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.content.res.ColorStateList;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.widget.*;

final class BuilderView extends ScrollView {
    static final int MINT = 0xff83e8c8, PAPER = 0xffecf2f4, MUTED = 0xffacbcc4, WARN = 0xffffbd96;
    private static final int PANEL = 0xff182229, LINE = 0xff304047, INK = 0xff10231f;
    final TextView source, key, output, status, description;
    final Button select, reset, exportSource, signing, build, save, install;

    BuilderView(Context context) {
        super(context);
        setFillViewport(true);
        setClipToPadding(false);
        setOnApplyWindowInsetsListener((v, insets) -> {
            setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        boolean wide = getResources().getConfiguration().screenWidthDp >= 720;
        int margin = wide ? 32 : 16;
        LinearLayout outer = box(false);
        outer.setGravity(Gravity.CENTER);
        outer.setPadding(dp(margin), dp(24), dp(margin), dp(24));
        addView(outer, new ScrollView.LayoutParams(-1, -2));
        LinearLayout content = box(false);
        outer.addView(content, new LinearLayout.LayoutParams(
                getResources().getConfiguration().screenWidthDp > 984 ? dp(920) : -1, -2));
        LinearLayout header = box(true);
        content.addView(header);
        ImageView icon = new ImageView(context);
        icon.setImageResource(R.drawable.pack);
        header.addView(icon, dp(58), dp(58));
        LinearLayout title = box(false);
        header.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
        TextView eyebrow = text(title, "PRISM  /  ANDROID", 11, MINT, 0);
        eyebrow.setLetterSpacing(.14f);
        text(title, "碎片战争打包器", wide ? 26 : 21, PAPER, 2).setTypeface(Typeface.DEFAULT_BOLD);
        if (wide) text(header, "●  离线可用", 14, MINT, 0);
        LinearLayout panels = box(wide);
        put(content, panels, 22);
        LinearLayout left = card(panels, wide, false);
        label(left, "游戏源码");
        source = text(left, "", 19, PAPER, 6);
        source.setMaxLines(1);
        source.setEllipsize(TextUtils.TruncateAt.MIDDLE);
        LinearLayout files = row(left, 12);
        select = button(files, "选择源码 ZIP", false, false);
        reset = button(files, "使用内置版", false, true);
        divider(left);
        label(left, "签名方式");
        key = text(left, "", 15, PAPER, 6);
        LinearLayout choices = row(left, 12);
        signing = button(choices, "沿用旧签名", false, false);
        exportSource = button(choices, "导出内置源码", false, true);

        LinearLayout right = card(panels, wide, true);
        label(right, "输出应用");
        output = text(right, "", 23, PAPER, 6);
        output.setTypeface(Typeface.DEFAULT_BOLD);
        description = text(right, "", 14, MUTED, 6);
        description.setLineSpacing(dp(3), 1);
        if (wide) right.addView(new Space(context), new LinearLayout.LayoutParams(-1, 0, 1));
        status = text(right, "", 14, MINT, 16);
        status.setMinLines(2);
        build = button(row(right, 10), "生成 APK", true, false);
        LinearLayout actions = row(right, 10);
        save = button(actions, "导出 APK", false, false);
        install = button(actions, "安装游戏", false, true);
        text(content, "源码与签名仅在本机处理。请只导入自己信任的游戏源码。", 13, MUTED, 16);
    }

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }

    private LinearLayout box(boolean horizontal) {
        LinearLayout view = new LinearLayout(getContext());
        view.setOrientation(horizontal ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        if (horizontal) view.setGravity(Gravity.CENTER_VERTICAL);
        return view;
    }

    private GradientDrawable surface(int fill, int stroke, int radius) {
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(fill);
        bg.setCornerRadius(dp(radius));
        bg.setStroke(dp(1), stroke);
        return bg;
    }

    private LinearLayout card(LinearLayout parent, boolean wide, boolean second) {
        LinearLayout view = box(false);
        view.setPadding(dp(20), dp(20), dp(20), dp(20));
        view.setBackground(surface(PANEL, LINE, 16));
        LinearLayout.LayoutParams lp = wide ? new LinearLayout.LayoutParams(0, -1, 1)
                : new LinearLayout.LayoutParams(-1, -2);
        if (second) { if (wide) lp.leftMargin = dp(16); else lp.topMargin = dp(14); }
        parent.addView(view, lp);
        return view;
    }

    private void put(LinearLayout parent, View child, int top) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.topMargin = dp(top);
        parent.addView(child, lp);
    }

    private LinearLayout row(LinearLayout parent, int top) {
        LinearLayout row = box(true);
        put(parent, row, top);
        return row;
    }

    private void divider(LinearLayout parent) {
        View line = new View(getContext());
        line.setBackgroundColor(LINE);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, dp(1));
        lp.topMargin = lp.bottomMargin = dp(18);
        parent.addView(line, lp);
    }

    private TextView text(LinearLayout parent, String value, int size, int color, int top) {
        TextView view = new TextView(getContext());
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setIncludeFontPadding(false);
        if (parent.getOrientation() == LinearLayout.HORIZONTAL) parent.addView(view);
        else put(parent, view, top);
        return view;
    }

    private void label(LinearLayout parent, String value) {
        text(parent, value, 13, MINT, 0).setTypeface(Typeface.DEFAULT_BOLD);
    }

    private Button button(LinearLayout parent, String value, boolean primary, boolean gap) {
        Button button = new Button(getContext());
        button.setAllCaps(false);
        button.setText(value);
        button.setTextSize(primary ? 17 : 14);
        button.setTextColor(primary ? INK : PAPER);
        button.setPadding(dp(5), dp(7), dp(5), dp(7));
        button.setMinHeight(dp(primary ? 54 : 48));
        button.setMinimumWidth(0);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x336fe9ca),
                surface(primary ? MINT : 0xff24333b, primary ? MINT : 0xff394e57, 10), null));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, -2, 1);
        if (gap) lp.leftMargin = dp(10);
        parent.addView(button, lp);
        return button;
    }

    static void enabled(Button button, boolean enabled) {
        button.setEnabled(enabled);
        button.setAlpha(enabled ? 1 : .42f);
    }
}
