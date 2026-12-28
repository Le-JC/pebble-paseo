#include "list_window.h"

#include <pebble.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "chat_window.h"
#include "comm.h"
#include "message_window.h"
#include "theme.h"

#define MAX_ITEMS 30
#define ROW_HEIGHT_RECT 52
#define ROW_HEIGHT_ROUND 60
#define SIDE_INSET 6
#define ROUND_EXTRA_INSET 24
#define ERROR_TEXT_MAX 224
#define SUB_BUFFER_SIZE 80

typedef struct {
  char id[64];
  char title[64];
  char sub[48];
  uint8_t flag;
} ChatItem;

typedef enum {
  LIST_LOADING,
  LIST_READY,
  LIST_EMPTY,
  LIST_FAILED
} ListState;

typedef struct {
  Window *window;
  StatusBarLayer *status_bar;
  MenuLayer *menu_layer;
  int16_t menu_height;
  ChatItem *items;
  uint16_t total;
  uint16_t count;
  ListState state;
  char error_text[ERROR_TEXT_MAX];
  uint32_t req;
  bool awaiting_req;
  bool have_first;
  char saved_id[64];
  uint16_t saved_row;
  bool archiving;
  char archive_id[64];
  char action_id[64];
  char action_title[64];
} ListWindow;

static ListWindow *s_active = NULL;
static ActionMenuLevel *s_action_root = NULL;

static void prv_on_message(const Message *message);
static void prv_select_click(MenuLayer *menu_layer, MenuIndex *cell_index, void *context);
static void prv_select_long_click(MenuLayer *menu_layer, MenuIndex *cell_index, void *context);
static void prv_appear(Window *window);
static void prv_unload(Window *window);
static void prv_action_open(ActionMenu *action_menu, const ActionMenuItem *action, void *context);
static void prv_action_archive(ActionMenu *action_menu, const ActionMenuItem *action,
                               void *context);
static void prv_action_keep(ActionMenu *action_menu, const ActionMenuItem *action, void *context);
static void prv_action_did_close(ActionMenu *action_menu, const ActionMenuItem *performed_action,
                                 void *context);
static void prv_action_each_item(const ActionMenuItem *item, void *context);

static void prv_copy(char *dst, size_t size, const char *src) {
  if (!size) {
    return;
  }
  snprintf(dst, size, "%s", src ? src : "");
}

static void prv_reload_reset(ListWindow *data) {
  if (!data->menu_layer) {
    return;
  }
  menu_layer_reload_data(data->menu_layer);
  menu_layer_set_selected_index(data->menu_layer, MenuIndex(0, 0), MenuRowAlignNone, false);
}

static void prv_reload_restore(ListWindow *data, bool final) {
  if (!data->menu_layer) {
    return;
  }
  menu_layer_reload_data(data->menu_layer);
  if (data->state != LIST_READY || !data->items || data->count == 0) {
    return;
  }
  uint16_t row = data->saved_row;
  bool found = false;
  if (data->saved_id[0] != '\0') {
    for (uint16_t i = 0; i < data->count; i++) {
      if (strcmp(data->items[i].id, data->saved_id) == 0) {
        row = i;
        found = true;
        break;
      }
    }
  }
  if (!found && row >= data->count) {
    row = (uint16_t)(data->count - 1);
  }
  MenuRowAlign align = final ? MenuRowAlignCenter : MenuRowAlignNone;
  menu_layer_set_selected_index(data->menu_layer, MenuIndex(0, row), align, false);
}

static void prv_fail(ListWindow *data, const char *text) {
  const char *error = (text && text[0] != '\0') ? text : "Something went wrong.";
  snprintf(data->error_text, sizeof(data->error_text), "%s\nSelect to try again", error);
  data->state = LIST_FAILED;
  prv_reload_reset(data);
}

static void prv_capture_selection(ListWindow *data) {
  data->saved_id[0] = '\0';
  data->saved_row = 0;
  if (!data->menu_layer) {
    return;
  }
  MenuIndex selected = menu_layer_get_selected_index(data->menu_layer);
  data->saved_row = selected.row;
  if (data->state == LIST_READY && data->items && selected.row < data->count) {
    prv_copy(data->saved_id, sizeof(data->saved_id), data->items[selected.row].id);
  }
}

static uint32_t prv_request(ListWindow *data, int op, const char *id) {
  data->req = 0;
  data->awaiting_req = true;
  uint32_t req = comm_request(op, id, NULL);
  data->awaiting_req = false;
  if (data->req == 0) {
    data->req = req;
  }
  return req;
}

static void prv_request_list(ListWindow *data) {
  data->have_first = false;
  prv_request(data, OP_LIST, NULL);
}

static void prv_handle_item(ListWindow *data, const Message *message) {
  int32_t index = message->index;
  bool first = !data->have_first;
  if (first) {
    prv_capture_selection(data);
    data->have_first = true;
    free(data->items);
    data->items = NULL;
    data->count = 0;
    data->total = 0;

    if (message->total <= 0) {
      data->state = LIST_EMPTY;
      prv_reload_reset(data);
      return;
    }
    uint16_t total = message->total > MAX_ITEMS ? MAX_ITEMS : (uint16_t)message->total;
    ChatItem *items = malloc((size_t)total * sizeof(ChatItem));
    if (!items) {
      prv_fail(data, "Not enough memory.");
      return;
    }
    data->items = items;
    data->total = total;
    data->state = LIST_READY;
  }

  if (data->state != LIST_READY || !data->items) {
    return;
  }
  if (index < 0 || index >= (int32_t)data->total) {
    return;
  }
  ChatItem *item = &data->items[index];
  prv_copy(item->id, sizeof(item->id), message->id);
  prv_copy(item->title, sizeof(item->title), message->title);
  prv_copy(item->sub, sizeof(item->sub), message->sub);
  item->flag = (uint8_t)message->flag;
  if (index + 1 > (int32_t)data->count) {
    data->count = (uint16_t)(index + 1);
  }

  if (first || index == (int32_t)data->total - 1) {
    prv_reload_restore(data, index == (int32_t)data->total - 1);
  }
}

static void prv_archive_done(ListWindow *data) {
  data->archiving = false;
  // The archive request replaced a list request that was still arriving.
  bool incomplete = data->count < data->total;
  int32_t found = -1;
  if (data->items) {
    for (uint16_t i = 0; i < data->count; i++) {
      if (strcmp(data->items[i].id, data->archive_id) == 0) {
        found = (int32_t)i;
        break;
      }
    }
  }
  if (found >= 0) {
    for (uint16_t i = (uint16_t)found; i + 1 < data->count; i++) {
      data->items[i] = data->items[i + 1];
    }
    data->count--;
  }
  data->archive_id[0] = '\0';

  if (data->count == 0 || !data->items) {
    data->state = LIST_EMPTY;
    free(data->items);
    data->items = NULL;
    data->total = 0;
    data->count = 0;
    prv_reload_reset(data);
  } else {
    data->state = LIST_READY;
    data->total = data->count;
    if (data->menu_layer) {
      menu_layer_reload_data(data->menu_layer);
      MenuIndex selected = menu_layer_get_selected_index(data->menu_layer);
      uint16_t row = selected.row;
      if (row >= data->count) {
        row = (uint16_t)(data->count - 1);
      }
      menu_layer_set_selected_index(data->menu_layer, MenuIndex(0, row), MenuRowAlignNone,
                                    false);
    }
  }
  vibes_short_pulse();
  if (incomplete) {
    prv_request_list(data);
  }
}

static void prv_on_message(const Message *message) {
  ListWindow *data = s_active;
  if (!data || !message) {
    return;
  }
  if ((uint32_t)message->req != data->req) {
    if (!(data->awaiting_req && data->req == 0 && message->req > 0)) {
      return;
    }
    data->req = (uint32_t)message->req;
  }

  switch (message->op) {
    case OP_ITEM:
      prv_handle_item(data, message);
      break;
    case OP_DONE:
      if (data->archiving) {
        prv_archive_done(data);
      }
      break;
    case OP_ERROR:
      if (data->archiving) {
        data->archiving = false;
        message_window_push(message->text ? message->text : "");
      } else if (data->state == LIST_READY && data->count > 0 && !data->have_first) {
        // A refresh failed while the old items are still visible: keep them.
      } else {
        prv_fail(data, message->text);
      }
      break;
    default:
      break;
  }
}

static void prv_request_archive(ListWindow *data) {
  prv_copy(data->archive_id, sizeof(data->archive_id), data->action_id);
  data->archiving = true;
  prv_request(data, OP_ARCHIVE, data->archive_id);
}

static void prv_action_open(ActionMenu *action_menu, const ActionMenuItem *action, void *context) {
  (void)action_menu;
  (void)action;
  (void)context;
  ListWindow *data = s_active;
  if (!data || data->archiving) {
    return;
  }
  chat_window_push_open(data->action_id, data->action_title);
}

static void prv_action_archive(ActionMenu *action_menu, const ActionMenuItem *action,
                               void *context) {
  (void)action_menu;
  (void)action;
  (void)context;
  ListWindow *data = s_active;
  if (!data || data->archiving) {
    return;
  }
  prv_request_archive(data);
}

static void prv_action_keep(ActionMenu *action_menu, const ActionMenuItem *action, void *context) {
  (void)action_menu;
  (void)action;
  (void)context;
}

static void prv_action_each_item(const ActionMenuItem *item, void *context) {
  (void)item;
  (void)context;
}

static void prv_action_did_close(ActionMenu *action_menu, const ActionMenuItem *performed_action,
                                 void *context) {
  (void)action_menu;
  (void)performed_action;
  (void)context;
  if (s_action_root) {
    action_menu_hierarchy_destroy(s_action_root, prv_action_each_item, NULL);
    s_action_root = NULL;
  }
}

static void prv_open_action_menu(ListWindow *data) {
  (void)data;
  if (s_action_root) {
    return;
  }
  ActionMenuLevel *root = action_menu_level_create(2);
  ActionMenuLevel *child = action_menu_level_create(2);
  if (!root || !child) {
    if (root) {
      action_menu_hierarchy_destroy(root, prv_action_each_item, NULL);
    }
    if (child) {
      action_menu_hierarchy_destroy(child, prv_action_each_item, NULL);
    }
    return;
  }
  bool ok = true;
  if (!action_menu_level_add_action(root, "Open", prv_action_open, NULL)) {
    ok = false;
  }
  if (!action_menu_level_add_action(child, "Archive this chat", prv_action_archive, NULL)) {
    ok = false;
  }
  if (!action_menu_level_add_action(child, "Keep it", prv_action_keep, NULL)) {
    ok = false;
  }
  if (!ok || !action_menu_level_add_child(root, child, "Archive")) {
    action_menu_hierarchy_destroy(child, prv_action_each_item, NULL);
    action_menu_hierarchy_destroy(root, prv_action_each_item, NULL);
    return;
  }

  ActionMenuConfig config = {0};
  config.root_level = root;
  config.context = NULL;
  config.did_close = prv_action_did_close;
  config.align = ActionMenuAlignTop;
  s_action_root = root;
  ActionMenu *menu = action_menu_open(&config);
  if (!menu) {
    action_menu_hierarchy_destroy(s_action_root, prv_action_each_item, NULL);
    s_action_root = NULL;
  }
}

static uint16_t prv_num_sections(MenuLayer *menu_layer, void *context) {
  (void)menu_layer;
  (void)context;
  return 1;
}

static uint16_t prv_num_rows(MenuLayer *menu_layer, uint16_t section_index, void *context) {
  (void)menu_layer;
  ListWindow *data = context;
  if (!data || section_index != 0) {
    return 0;
  }
  if (data->state == LIST_READY) {
    return data->count;
  }
  return 1;
}

static int16_t prv_cell_height(MenuLayer *menu_layer, MenuIndex *cell_index, void *context) {
  (void)menu_layer;
  (void)cell_index;
  ListWindow *data = context;
  if (!data) {
    return PBL_IF_ROUND_ELSE(ROW_HEIGHT_ROUND, ROW_HEIGHT_RECT);
  }
  if (data->state == LIST_READY) {
    return PBL_IF_ROUND_ELSE(ROW_HEIGHT_ROUND, ROW_HEIGHT_RECT);
  }
  return data->menu_height;
}

static void prv_draw_message(GContext *ctx, const Layer *cell_layer, const ListWindow *data) {
  GRect bounds = layer_get_bounds(cell_layer);
  bool highlighted = menu_cell_layer_is_highlighted(cell_layer);
  graphics_context_set_text_color(ctx, highlighted ? theme_highlight_text() : theme_text());

  const char *text = "";
  switch (data->state) {
    case LIST_LOADING:
      text = "Loading…";
      break;
    case LIST_EMPTY:
      text = "No active chats.";
      break;
    case LIST_FAILED:
      text = data->error_text;
      break;
    default:
      break;
  }

  int16_t inset = SIDE_INSET;
#if defined(PBL_ROUND)
  if (!highlighted) {
    inset += ROUND_EXTRA_INSET;
  }
#endif
  int16_t width = bounds.size.w - 2 * inset;
  if (width < 0) {
    width = 0;
  }
  GFont font = fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
  GRect measure_box = GRect(inset, 0, width, bounds.size.h);
  GSize content = graphics_text_layout_get_content_size(
      text, font, measure_box, GTextOverflowModeWordWrap, GTextAlignmentCenter);
  int16_t y = (bounds.size.h - content.h) / 2;
  if (y < 0) {
    y = 0;
  }
  GRect box = GRect(inset, y, width, bounds.size.h - y);
  graphics_draw_text(ctx, text, font, box, GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);
}

static void prv_draw_chat(GContext *ctx, const Layer *cell_layer, const ChatItem *item) {
  GRect bounds = layer_get_bounds(cell_layer);
  bool highlighted = menu_cell_layer_is_highlighted(cell_layer);
  graphics_context_set_text_color(ctx, highlighted ? theme_highlight_text() : theme_text());

  int16_t inset = SIDE_INSET;
#if defined(PBL_ROUND)
  if (!highlighted) {
    inset += ROUND_EXTRA_INSET;
  }
#endif
  int16_t width = bounds.size.w - 2 * inset;
  if (width < 0) {
    width = 0;
  }
  GTextAlignment align = PBL_IF_ROUND_ELSE(GTextAlignmentCenter, GTextAlignmentLeft);

  GFont title_font = fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
  GFont sub_font = fonts_get_system_font(FONT_KEY_GOTHIC_18);
  int16_t title_y = PBL_IF_ROUND_ELSE(5, 2);
  int16_t sub_y = PBL_IF_ROUND_ELSE(32, 28);

  GRect title_box = GRect(inset, title_y, width, 30);
  graphics_draw_text(ctx, item->title, title_font, title_box, GTextOverflowModeTrailingEllipsis,
                     align, NULL);

  const char *prefix = "";
  switch (item->flag) {
    case FLAG_WORKING:
      prefix = "Working · ";
      break;
    case FLAG_APPROVAL:
      prefix = "Needs approval · ";
      break;
    case FLAG_ERROR:
      prefix = "Error · ";
      break;
    default:
      prefix = "";
      break;
  }
  char sub[SUB_BUFFER_SIZE];
  snprintf(sub, sizeof(sub), "%s%s", prefix, item->sub);
  GRect sub_box = GRect(inset, sub_y, width, 24);
  graphics_draw_text(ctx, sub, sub_font, sub_box, GTextOverflowModeTrailingEllipsis, align, NULL);
}

static void prv_draw_row(GContext *ctx, const Layer *cell_layer, MenuIndex *cell_index,
                         void *context) {
  ListWindow *data = context;
  if (!data || cell_index->section != 0) {
    return;
  }
  if (data->state == LIST_READY) {
    if (!data->items || cell_index->row >= data->count) {
      return;
    }
    prv_draw_chat(ctx, cell_layer, &data->items[cell_index->row]);
  } else {
    prv_draw_message(ctx, cell_layer, data);
  }
}

static void prv_select_click(MenuLayer *menu_layer, MenuIndex *cell_index, void *context) {
  (void)menu_layer;
  ListWindow *data = context;
  if (!data || cell_index->section != 0) {
    return;
  }
  switch (data->state) {
    case LIST_FAILED:
      data->state = LIST_LOADING;
      prv_reload_reset(data);
      prv_request_list(data);
      break;
    case LIST_READY:
      if (data->archiving) {
        return;
      }
      if (!data->items || cell_index->row >= data->count) {
        return;
      }
      chat_window_push_open(data->items[cell_index->row].id, data->items[cell_index->row].title);
      break;
    default:
      break;
  }
}

static void prv_select_long_click(MenuLayer *menu_layer, MenuIndex *cell_index, void *context) {
  (void)menu_layer;
  ListWindow *data = context;
  if (!data || cell_index->section != 0) {
    return;
  }
  if (data->state != LIST_READY || data->archiving) {
    return;
  }
  if (!data->items || cell_index->row >= data->count) {
    return;
  }
  prv_copy(data->action_id, sizeof(data->action_id), data->items[cell_index->row].id);
  prv_copy(data->action_title, sizeof(data->action_title), data->items[cell_index->row].title);
  prv_open_action_menu(data);
}

static MenuLayerCallbacks s_menu_callbacks = {
    .get_num_sections = prv_num_sections,
    .get_num_rows = prv_num_rows,
    .get_cell_height = prv_cell_height,
    .draw_row = prv_draw_row,
    .select_click = prv_select_click,
    .select_long_click = prv_select_long_click,
};

static void prv_apply_theme(Window *window) {
  ListWindow *data = window_get_user_data(window);
  if (data && data->menu_layer) {
    theme_style_menu(data->menu_layer);
  }
}

static void prv_appear(Window *window) {
  ListWindow *data = window_get_user_data(window);
  if (!data) {
    return;
  }
  theme_follow(window, prv_apply_theme);
  s_active = data;
  comm_set_handler(prv_on_message);
  if (data->archiving) {
    return;
  }
  if (data->state != LIST_READY && data->state != LIST_LOADING) {
    data->state = LIST_LOADING;
    prv_reload_reset(data);
  }
  prv_request_list(data);
}

static void prv_unload(Window *window) {
  ListWindow *data = window_get_user_data(window);
  if (!data) {
    return;
  }
  if (!data->archiving) {
    comm_cancel(data->req);
  }
  if (s_active == data) {
    s_active = NULL;
  }
  comm_clear_handler(prv_on_message);
  if (data->menu_layer) {
    menu_layer_destroy(data->menu_layer);
  }
  if (data->status_bar) {
    status_bar_layer_destroy(data->status_bar);
  }
  window_destroy(window);
  free(data->items);
  free(data);
}

void list_window_push(void) {
  ListWindow *data = calloc(1, sizeof(ListWindow));
  if (!data) {
    return;
  }
  data->state = LIST_LOADING;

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
  data->menu_height = menu_frame.size.h;
  data->menu_layer = menu_layer_create(menu_frame);
  if (!data->menu_layer) {
    if (data->status_bar) {
      status_bar_layer_destroy(data->status_bar);
    }
    window_destroy(data->window);
    free(data);
    return;
  }

  menu_layer_set_callbacks(data->menu_layer, data, s_menu_callbacks);
  PBL_IF_ROUND_ELSE(menu_layer_set_center_focused(data->menu_layer, true), (void)0);
  menu_layer_set_click_config_onto_window(data->menu_layer, data->window);
  layer_add_child(root, menu_layer_get_layer(data->menu_layer));

  window_stack_push(data->window, true);
}
