#include "chat_window.h"

#include <pebble.h>
#include <stdlib.h>
#include <string.h>

#include "comm.h"

typedef struct {
  Window *window;
  TextLayer *text_layer;
  char *display;
} ChatWindow;

static char *prv_copy_string(const char *text) {
  const char *source = text ? text : "";
  size_t len = strlen(source);
  char *copy = malloc(len + 1);
  if (copy) {
    memcpy(copy, source, len + 1);
  }
  return copy;
}

static void prv_unload(Window *window) {
  ChatWindow *data = window_get_user_data(window);
  if (!data) {
    return;
  }
  if (data->text_layer) {
    text_layer_destroy(data->text_layer);
  }
  free(data->display);
  window_destroy(window);
  free(data);
}

static void prv_push(const char *display, int op, const char *id, const char *request_text) {
  ChatWindow *data = calloc(1, sizeof(ChatWindow));
  if (!data) {
    (void)comm_request(op, id, request_text);
    return;
  }

  data->display = prv_copy_string(display);
  data->window = window_create();
  if (!data->display || !data->window) {
    free(data->display);
    if (data->window) {
      window_destroy(data->window);
    }
    free(data);
    (void)comm_request(op, id, request_text);
    return;
  }

  window_set_user_data(data->window, data);
  window_set_window_handlers(data->window, (WindowHandlers){
                                                .unload = prv_unload,
                                              });

  Layer *root = window_get_root_layer(data->window);
  GRect bounds = layer_get_bounds(root);
  GFont font = fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
  GSize text_size = graphics_text_layout_get_content_size(
      data->display, font, bounds, GTextOverflowModeWordWrap, GTextAlignmentCenter);
  int16_t y = (bounds.size.h - (int16_t)text_size.h) / 2;
  if (y < 0) {
    y = 0;
  }

  data->text_layer = text_layer_create(GRect(0, y, bounds.size.w, bounds.size.h - y));
  if (data->text_layer) {
    text_layer_set_background_color(data->text_layer, GColorClear);
    text_layer_set_text_color(data->text_layer, GColorBlack);
    text_layer_set_font(data->text_layer, font);
    text_layer_set_text_alignment(data->text_layer, GTextAlignmentCenter);
    text_layer_set_overflow_mode(data->text_layer, GTextOverflowModeWordWrap);
    text_layer_set_text(data->text_layer, data->display);
    layer_add_child(root, text_layer_get_layer(data->text_layer));
  }

  window_stack_push(data->window, true);
  (void)comm_request(op, id, request_text);
}

void chat_window_push_new(const char *text) {
  prv_push(text, OP_ASK, NULL, text);
}

void chat_window_push_open(const char *id, const char *title) {
  prv_push(title, OP_OPEN, id, NULL);
}
