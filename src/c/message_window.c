#include "message_window.h"

#include <pebble.h>
#include <stdlib.h>
#include <string.h>

#include "theme.h"

typedef struct {
  Window *window;
  TextLayer *text_layer;
  char *text;
} MessageWindow;

static char *prv_copy_string(const char *text) {
  const char *source = text ? text : "";
  size_t len = strlen(source);
  char *copy = malloc(len + 1);
  if (copy) {
    memcpy(copy, source, len + 1);
  }
  return copy;
}

static void prv_apply_theme(Window *window) {
  MessageWindow *data = window_get_user_data(window);
  if (data && data->text_layer) {
    text_layer_set_text_color(data->text_layer, theme_text());
  }
}

static void prv_appear(Window *window) {
  theme_follow(window, prv_apply_theme);
}

static void prv_unload(Window *window) {
  MessageWindow *data = window_get_user_data(window);
  if (!data) {
    return;
  }
  if (data->text_layer) {
    text_layer_destroy(data->text_layer);
  }
  free(data->text);
  window_destroy(window);
  free(data);
}

void message_window_push(const char *text) {
  MessageWindow *data = calloc(1, sizeof(MessageWindow));
  if (!data) {
    return;
  }

  data->text = prv_copy_string(text);
  data->window = window_create();
  if (!data->text || !data->window) {
    free(data->text);
    if (data->window) {
      window_destroy(data->window);
    }
    free(data);
    return;
  }

  window_set_user_data(data->window, data);
  window_set_window_handlers(data->window, (WindowHandlers){
                                                .appear = prv_appear,
                                                .unload = prv_unload,
                                              });

  Layer *root = window_get_root_layer(data->window);
  GRect bounds = layer_get_bounds(root);
  GFont font = fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
  GSize text_size = graphics_text_layout_get_content_size(
      data->text, font, bounds, GTextOverflowModeWordWrap, GTextAlignmentCenter);
  int16_t y = (bounds.size.h - (int16_t)text_size.h) / 2;
  if (y < 0) {
    y = 0;
  }

  data->text_layer = text_layer_create(GRect(0, y, bounds.size.w, bounds.size.h - y));
  if (data->text_layer) {
    text_layer_set_background_color(data->text_layer, GColorClear);
    text_layer_set_font(data->text_layer, font);
    text_layer_set_text_alignment(data->text_layer, GTextAlignmentCenter);
    text_layer_set_overflow_mode(data->text_layer, GTextOverflowModeWordWrap);
    text_layer_set_text(data->text_layer, data->text);
    layer_add_child(root, text_layer_get_layer(data->text_layer));
  }

  window_stack_push(data->window, true);
}
