#pragma once

#include <pebble.h>

// Light or dark colors, following the watch's own dark mode setting. Watches with firmware older
// than 4.45 have no such setting and always get the light colors.

typedef void (*ThemeApply)(Window *window);

void theme_init(void);
void theme_deinit(void);

GColor theme_background(void);
GColor theme_text(void);
GColor theme_highlight_text(void);

// Sets the background and colors of a menu.
void theme_style_menu(MenuLayer *menu_layer);

// Call from a window's appear handler. Colors the window's background and calls `apply` for the
// rest, now and each time the setting changes until another window calls this.
void theme_follow(Window *window, ThemeApply apply);
