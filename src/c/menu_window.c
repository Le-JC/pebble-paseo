#include "menu_window.h"

#include <pebble.h>
#include <stdlib.h>

#include "chat_window.h"
#include "list_window.h"
#include "theme.h"
#include "voice.h"

typedef struct {
  Window *window;
  StatusBarLayer *status_bar;
  MenuLayer *menu_layer;
} MenuWindow;

static void prv_on_voice(const char *text) {
  if (text) {
    chat_window_push_new(text);
  }
}

static uint16_t prv_num_sections(MenuLayer *menu_layer, void *context) {
  (void)menu_layer;
  (void)context;
  return 1;
}

static uint16_t prv_num_rows(MenuLayer *menu_layer, uint16_t section_index, void *context) {
  (void)menu_layer;
  (void)context;
  return section_index == 0 ? 2 : 0;
}

static void prv_draw_row(GContext *ctx, const Layer *cell_layer, MenuIndex *cell_index,
                         void *context) {
  (void)context;
  if (cell_index->section != 0) {
    return;
  }
  switch (cell_index->row) {
    case 0:
      menu_cell_basic_draw(ctx, cell_layer, "New chat", "Ask a question", NULL);
      break;
    case 1:
      menu_cell_basic_draw(ctx, cell_layer, "Chats", "Continue or archive", NULL);
      break;
    default:
      break;
  }
}

static void prv_select_click(MenuLayer *menu_layer, MenuIndex *cell_index, void *context) {
  (void)menu_layer;
  (void)context;
  if (cell_index->section != 0) {
    return;
  }
  switch (cell_index->row) {
    case 0:
      voice_start(prv_on_voice);
      break;
    case 1:
      list_window_push();
      break;
    default:
      break;
  }
}

static MenuLayerCallbacks s_menu_callbacks = {
  .get_num_sections = prv_num_sections,
  .get_num_rows = prv_num_rows,
  .draw_row = prv_draw_row,
  .select_click = prv_select_click,
};

static void prv_apply_theme(Window *window) {
  MenuWindow *data = window_get_user_data(window);
  if (data && data->menu_layer) {
    theme_style_menu(data->menu_layer);
  }
}

static void prv_appear(Window *window) {
  theme_follow(window, prv_apply_theme);
}

static void prv_unload(Window *window) {
  MenuWindow *data = window_get_user_data(window);
  if (!data) {
    return;
  }
  if (data->menu_layer) {
    menu_layer_destroy(data->menu_layer);
  }
  if (data->status_bar) {
    status_bar_layer_destroy(data->status_bar);
  }
  window_destroy(window);
  free(data);
}

void menu_window_push_animated(bool animated) {
  MenuWindow *data = calloc(1, sizeof(MenuWindow));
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
                                                .appear = prv_appear,
                                                .unload = prv_unload,
                                              });

  Layer *root = window_get_root_layer(data->window);
  GRect bounds = layer_get_bounds(root);

  data->status_bar = status_bar_layer_create();
  if (data->status_bar) {
    layer_add_child(root, status_bar_layer_get_layer(data->status_bar));
  }

  GRect menu_frame =
      GRect(0, STATUS_BAR_LAYER_HEIGHT, bounds.size.w, bounds.size.h - STATUS_BAR_LAYER_HEIGHT);
  data->menu_layer = menu_layer_create(menu_frame);
  if (data->menu_layer) {
    menu_layer_set_callbacks(data->menu_layer, NULL, s_menu_callbacks);
    PBL_IF_ROUND_ELSE(menu_layer_set_center_focused(data->menu_layer, true), (void)0);
    menu_layer_set_click_config_onto_window(data->menu_layer, data->window);
    layer_add_child(root, menu_layer_get_layer(data->menu_layer));
  }

  window_stack_push(data->window, animated);
}

void menu_window_push(void) {
  menu_window_push_animated(true);
}
