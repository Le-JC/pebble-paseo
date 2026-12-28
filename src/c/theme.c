#include "theme.h"

#include <pebble.h>

// PebbleOS 4.45 added dark_mode_service_peek(), _subscribe() and _unsubscribe(), but the newest
// SDK (4.44) does not have them yet. Every SDK function is a small stub that jumps through a table
// of function addresses in the firmware. Entries never move, so these three can be called by their
// place in that table. When the SDK's pebble.h declares them, call them
// directly and remove the table lookup (keep the firmware version check).
#define DARK_MODE_MAJOR 4
#define DARK_MODE_MINOR 45
#define PEEK_OFFSET 2736
#define SUBSCRIBE_OFFSET 2740
#define UNSUBSCRIBE_OFFSET 2744

typedef void (*DarkModeHandler)(bool is_dark);
typedef bool (*PeekFunction)(void);
typedef void (*SubscribeFunction)(DarkModeHandler handler);
typedef void (*UnsubscribeFunction)(void);

static PeekFunction s_peek = NULL;
static SubscribeFunction s_subscribe = NULL;
static UnsubscribeFunction s_unsubscribe = NULL;

static bool s_dark = false;
static Window *s_window = NULL;
static ThemeApply s_apply = NULL;

static bool prv_firmware_has_dark_mode(void) {
  WatchInfoVersion version = watch_info_get_firmware_version();
  return version.major > DARK_MODE_MAJOR ||
         (version.major == DARK_MODE_MAJOR && version.minor >= DARK_MODE_MINOR);
}

// Finds the firmware's function table from an SDK stub: "push {r0-r3}; r1 = offset; b.w jump",
// where the code at `jump` is followed by the table's address. Returns 0 if the code looks different.
static uintptr_t prv_find_table(void) {
  const uint16_t *stub = (const uint16_t *)((uintptr_t)watch_info_get_firmware_version & ~1u);
  if (stub[0] != 0xb40f) {
    return 0;
  }
  for (int i = 2; i <= 3; i++) {
    uint32_t high = stub[i];
    uint32_t low = stub[i + 1];
    if ((high & 0xf800) != 0xf000 || (low & 0xd000) != 0x9000) {
      continue;
    }
    // Thumb-2 B.W, encoding T4.
    uint32_t sign = (high >> 10) & 1;
    uint32_t i1 = ((low >> 13) & 1) ^ sign ^ 1;
    uint32_t i2 = ((low >> 11) & 1) ^ sign ^ 1;
    uint32_t distance = (sign ? 0xff000000u : 0) | (i1 << 23) | (i2 << 22) |
                        ((high & 0x3ff) << 12) | ((low & 0x7ff) << 1);
    const uint16_t *jump = (const uint16_t *)((uintptr_t)&stub[i] + 4 + distance);
    // add r3, pc, #12; ldr r0, [r3]; add r0, r1; ldr r2, [r0]
    if (jump[0] != 0xa303 || jump[1] != 0x6818 || jump[2] != 0x4408 || jump[3] != 0x6802) {
      return 0;
    }
    return *(const uint32_t *)&jump[8];
  }
  return 0;
}

static uintptr_t prv_lookup(uintptr_t table, uint32_t offset) {
  return *(const uint32_t *)(table + offset);
}

static void prv_refresh(void) {
  if (s_window) {
    window_set_background_color(s_window, theme_background());
    s_apply(s_window);
  }
}

static void prv_on_change(bool is_dark) {
  s_dark = is_dark;
  prv_refresh();
}

void theme_init(void) {
  if (!prv_firmware_has_dark_mode()) {
    return;
  }
  uintptr_t table = prv_find_table();
  if (!table) {
    return;
  }
  s_peek = (PeekFunction)prv_lookup(table, PEEK_OFFSET);
  s_subscribe = (SubscribeFunction)prv_lookup(table, SUBSCRIBE_OFFSET);
  s_unsubscribe = (UnsubscribeFunction)prv_lookup(table, UNSUBSCRIBE_OFFSET);
  s_dark = s_peek();
  s_subscribe(prv_on_change);
}

void theme_deinit(void) {
  if (s_unsubscribe) {
    s_unsubscribe();
  }
  s_window = NULL;
}

GColor theme_background(void) {
  return s_dark ? GColorBlack : GColorWhite;
}

GColor theme_text(void) {
  return s_dark ? GColorWhite : GColorBlack;
}

// Color watches highlight in blue. The others swap the background and text colors.
GColor theme_highlight_text(void) {
  return PBL_IF_COLOR_ELSE(GColorWhite, theme_background());
}

void theme_style_menu(MenuLayer *menu_layer) {
  menu_layer_set_normal_colors(menu_layer, theme_background(), theme_text());
  menu_layer_set_highlight_colors(
      menu_layer, PBL_IF_COLOR_ELSE(GColorCobaltBlue, theme_text()), theme_highlight_text());
  layer_mark_dirty(menu_layer_get_layer(menu_layer));
}

void theme_follow(Window *window, ThemeApply apply) {
  s_window = window;
  s_apply = apply;
  prv_refresh();
}
