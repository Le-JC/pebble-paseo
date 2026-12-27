#include "list_window.h"

#include <pebble.h>
#include <stdlib.h>

typedef struct {
  Window *window;
  TextLayer *text_layer;
} ListWindow;

static void prv_unload(Window *window) {
  ListWindow *data = window_get_user_data(window);
  if (!data) {
    return;
  }
  if (data->text_layer) {
    text_layer_destroy(data->text_layer);
  }
  window_destroy(window);
  free(data);
}

void list_window_push(void) {
  ListWindow *data = calloc(1, sizeof(ListWindow));
  if (!data) {
    return;
  }

  data->window = window_create();
  if (!data->window) {
    free(data);
    return;
  }

  window_set_user_data(data->window, data);
  window_set_window_handlers(data->window, (WindowHandlers){
                                                .unload = prv_unload,
                                              });

  Layer *root = window_get_root_layer(data->window);
  GRect bounds = layer_get_bounds(root);
  data->text_layer = text_layer_create(bounds);
  if (data->text_layer) {
    text_layer_set_background_color(data->text_layer, GColorClear);
    text_layer_set_text_color(data->text_layer, GColorBlack);
    text_layer_set_font(data->text_layer, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD));
    text_layer_set_text_alignment(data->text_layer, GTextAlignmentCenter);
    text_layer_set_overflow_mode(data->text_layer, GTextOverflowModeWordWrap);
    text_layer_set_text(data->text_layer, "Chats");
    layer_add_child(root, text_layer_get_layer(data->text_layer));
  }

  window_stack_push(data->window, true);
}
