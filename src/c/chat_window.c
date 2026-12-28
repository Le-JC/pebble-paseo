#include "chat_window.h"

#include <pebble.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "comm.h"
#include "theme.h"
#include "voice.h"

typedef enum {
  CHAT_SENDING,
  CHAT_WAITING,
  CHAT_LOADING,
  CHAT_REPLY,
  CHAT_APPROVAL,
  CHAT_AGENT_ERROR,
  CHAT_FAILED
} ChatState;

typedef struct {
  Window *window;
  StatusBarLayer *status_bar;
  ScrollLayer *scroll;
  TextLayer *text_layer;
  char chat_id[64];
  char title[64];
  char last_text[512];
  uint32_t req;
  ChatState state;
  int32_t error_flag;
  bool opened;
  bool had_chat;
  bool awaiting_req;
  bool vibrate;
  int32_t last_op;
  char *reply;
  size_t reply_len;
  size_t reply_cap;
  int32_t reply_next;
  bool reply_oom;
  char *display;
} ChatWindow;

static ChatWindow *s_active = NULL;
static ChatWindow *s_voice_chat = NULL;
static const char s_oom[] = "Not enough memory.";

#define REPLY_MAX_BYTES 4000
#define LAYOUT_MAX_HEIGHT 20000
#define BOTTOM_PADDING 12
#define SIDE_INSET 6

static void prv_on_message(const Message *message);
static void prv_click_config_provider(void *context);
static void prv_select_click(ClickRecognizerRef recognizer, void *context);
static void prv_on_voice(const char *text);
static void prv_unload(Window *window);
static void prv_appear(Window *window);

static void prv_copy(char *dst, size_t size, const char *src) {
  if (!size) {
    return;
  }
  snprintf(dst, size, "%s", src ? src : "");
}

static void prv_update_layout(ChatWindow *data) {
  if (!data->scroll || !data->text_layer) {
    return;
  }
  GRect scroll_frame = layer_get_frame(scroll_layer_get_layer(data->scroll));
  int16_t width = scroll_frame.size.w;
  int16_t text_x = PBL_IF_RECT_ELSE(SIDE_INSET, 0);
  int16_t text_w = PBL_IF_RECT_ELSE((int16_t)(width - 2 * SIDE_INSET), width);
  Layer *text_node = text_layer_get_layer(data->text_layer);
  layer_set_frame(text_node, GRect(text_x, 0, text_w, LAYOUT_MAX_HEIGHT));
  GSize content_size = text_layer_get_content_size(data->text_layer);
  int16_t text_h = content_size.h;
  if (text_h < 0) {
    text_h = 0;
  }
  // The measured height leaves out the last line's descenders.
  text_h += 6;
  text_layer_set_size(data->text_layer, GSize(text_w, text_h));
  scroll_layer_set_content_size(data->scroll, GSize(width, (int16_t)(text_h + BOTTOM_PADDING)));
  scroll_layer_set_content_offset(data->scroll, GPointZero, false);
  layer_mark_dirty(text_node);
}

static void prv_apply_display(ChatWindow *data, char *buffer) {
  free(data->display);
  data->display = buffer;
  text_layer_set_text(data->text_layer, buffer ? buffer : s_oom);
  prv_update_layout(data);
}

static void prv_show_one(ChatWindow *data, const char *format, const char *a) {
  int needed = snprintf(NULL, 0, format, a);
  if (needed < 0) {
    prv_apply_display(data, NULL);
    return;
  }
  char *buffer = malloc((size_t)needed + 1);
  if (!buffer) {
    prv_apply_display(data, NULL);
    return;
  }
  snprintf(buffer, (size_t)needed + 1, format, a);
  prv_apply_display(data, buffer);
}

static void prv_show_two(ChatWindow *data, const char *format, const char *a, const char *b) {
  int needed = snprintf(NULL, 0, format, a, b);
  if (needed < 0) {
    prv_apply_display(data, NULL);
    return;
  }
  char *buffer = malloc((size_t)needed + 1);
  if (!buffer) {
    prv_apply_display(data, NULL);
    return;
  }
  snprintf(buffer, (size_t)needed + 1, format, a, b);
  prv_apply_display(data, buffer);
}

static void prv_reset_reply(ChatWindow *data) {
  data->reply_len = 0;
  data->reply_next = 0;
  data->reply_oom = false;
  if (data->reply) {
    data->reply[0] = '\0';
  }
}

static void prv_append_reply(ChatWindow *data, const char *text) {
  if (!text || data->reply_oom) {
    return;
  }
  size_t part_len = strlen(text);
  size_t room = REPLY_MAX_BYTES - data->reply_len;
  if (part_len > room) {
    part_len = room;
  }
  size_t needed = data->reply_len + part_len + 1;
  if (needed > data->reply_cap) {
    char *grown = realloc(data->reply, needed);
    if (!grown) {
      data->reply_oom = true;
      return;
    }
    data->reply = grown;
    data->reply_cap = needed;
  }
  memcpy(data->reply + data->reply_len, text, part_len);
  data->reply_len += part_len;
  data->reply[data->reply_len] = '\0';
}

static bool prv_can_retry(const ChatWindow *data) {
  if (data->last_op == OP_OPEN) {
    return data->chat_id[0] != '\0';
  }
  if (data->last_op == OP_ASK || data->last_op == OP_SEND) {
    return data->last_text[0] != '\0';
  }
  return false;
}

static void prv_show_sending(ChatWindow *data) {
  prv_show_one(data, "You: %s\n\nSending…", data->last_text);
}

static void prv_show_waiting(ChatWindow *data) {
  if (data->last_op == OP_OPEN) {
    prv_show_one(data, "%s\n\nThinking…", data->title);
  } else {
    prv_show_one(data, "You: %s\n\nThinking…", data->last_text);
  }
}

static void prv_show_loading(ChatWindow *data) {
  prv_show_one(data, "%s\n\nLoading…", data->title);
}

static void prv_show_reply(ChatWindow *data) {
  if (data->reply_oom) {
    prv_apply_display(data, NULL);
    return;
  }
  const char *reply = data->reply ? data->reply : "";
  if (data->opened && data->title[0] != '\0') {
    prv_show_two(data, "%s\n\n%s\n\n— Select to answer", data->title, reply);
  } else {
    prv_show_one(data, "%s\n\n— Select to answer", reply);
  }
}

static void prv_show_approval(ChatWindow *data) {
  if (data->reply_oom) {
    prv_apply_display(data, NULL);
    return;
  }
  const char *reply = data->reply ? data->reply : "";
  if (data->opened && data->title[0] != '\0') {
    prv_show_two(data, "%s\n\n%s\n\nApprove this in Paseo.", data->title, reply);
  } else {
    prv_show_one(data, "%s\n\nApprove this in Paseo.", reply);
  }
}

static void prv_show_failed(ChatWindow *data, const char *error_text) {
  const char *text = error_text ? error_text : "";
  if (data->error_flag == FLAG_MAYBE_SENT) {
    if (data->chat_id[0] != '\0') {
      prv_show_one(data, "%s\n\nSelect to answer", text);
    } else {
      prv_show_one(data, "%s", text);
    }
  } else {
    if (prv_can_retry(data)) {
      prv_show_one(data, "%s\n\n— Select to try again", text);
    } else {
      prv_show_one(data, "%s", text);
    }
  }
}

static uint32_t prv_request(ChatWindow *data, int op, const char *id, const char *text) {
  data->req = 0;
  data->awaiting_req = true;
  uint32_t req = comm_request(op, id, text);
  data->awaiting_req = false;
  if (data->req == 0) {
    data->req = req;
  }
  return req;
}

static void prv_prepare_request(ChatWindow *data, int op) {
  data->last_op = op;
  data->had_chat = false;
  data->error_flag = FLAG_NOT_SENT;
  prv_reset_reply(data);
}

static void prv_on_message(const Message *message) {
  ChatWindow *data = s_active;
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
    case OP_CHAT:
      prv_copy(data->chat_id, sizeof(data->chat_id), message->id);
      data->had_chat = true;
      if (message->title && message->title[0] != '\0') {
        prv_copy(data->title, sizeof(data->title), message->title);
      }
      if (data->state == CHAT_SENDING) {
        data->state = CHAT_WAITING;
        prv_show_waiting(data);
      } else if (data->state == CHAT_LOADING) {
        prv_show_loading(data);
      }
      break;
    case OP_REPLY:
      if (message->index == 0) {
        prv_reset_reply(data);
      }
      if (message->index != data->reply_next) {
        break;
      }
      prv_append_reply(data, message->text ? message->text : "");
      data->reply_next++;
      break;
    case OP_STATE:
      if (message->flag == FLAG_WORKING) {
        data->state = CHAT_WAITING;
        data->vibrate = true;
        prv_show_waiting(data);
      } else if (message->flag == FLAG_IDLE) {
        data->state = CHAT_REPLY;
        prv_show_reply(data);
        scroll_layer_set_content_offset(data->scroll, GPointZero, false);
        if (data->vibrate) {
          vibes_short_pulse();
          data->vibrate = false;
        }
      } else if (message->flag == FLAG_APPROVAL) {
        data->state = CHAT_APPROVAL;
        prv_show_approval(data);
        scroll_layer_set_content_offset(data->scroll, GPointZero, false);
        if (data->vibrate) {
          vibes_short_pulse();
          data->vibrate = false;
        }
      } else if (message->flag == FLAG_ERROR) {
        data->state = CHAT_AGENT_ERROR;
        prv_show_reply(data);
        scroll_layer_set_content_offset(data->scroll, GPointZero, false);
        if (data->vibrate) {
          vibes_short_pulse();
          data->vibrate = false;
        }
      }
      break;
    case OP_ERROR:
      data->state = CHAT_FAILED;
      data->error_flag = message->flag;
      prv_show_failed(data, message->text);
      if (data->vibrate) {
        vibes_short_pulse();
        data->vibrate = false;
      }
      break;
    default:
      break;
  }
}

static void prv_retry(ChatWindow *data) {
  if (!prv_can_retry(data)) {
    return;
  }
  if (data->had_chat && data->chat_id[0] != '\0') {
    data->opened = true;
    prv_prepare_request(data, OP_OPEN);
    data->state = CHAT_LOADING;
    prv_show_loading(data);
    prv_request(data, OP_OPEN, data->chat_id, NULL);
    return;
  }
  int32_t op = data->last_op;
  if (op == OP_OPEN) {
    prv_prepare_request(data, OP_OPEN);
    data->state = CHAT_LOADING;
    prv_show_loading(data);
    prv_request(data, OP_OPEN, data->chat_id, NULL);
  } else if (op == OP_SEND) {
    prv_prepare_request(data, OP_SEND);
    data->state = CHAT_SENDING;
    data->vibrate = true;
    prv_show_sending(data);
    prv_request(data, OP_SEND, data->chat_id, data->last_text);
  } else if (op == OP_ASK) {
    prv_prepare_request(data, OP_ASK);
    data->state = CHAT_SENDING;
    data->vibrate = true;
    prv_show_sending(data);
    prv_request(data, OP_ASK, NULL, data->last_text);
  }
}

static void prv_start_voice(ChatWindow *data) {
  s_voice_chat = data;
  voice_start(prv_on_voice);
}

static void prv_on_voice(const char *text) {
  ChatWindow *data = s_voice_chat;
  s_voice_chat = NULL;
  if (!data || data != s_active) {
    return;
  }
  if (!text || text[0] == '\0') {
    return;
  }
  prv_copy(data->last_text, sizeof(data->last_text), text);
  prv_prepare_request(data, OP_SEND);
  data->state = CHAT_SENDING;
  data->vibrate = true;
  prv_show_sending(data);
  prv_request(data, OP_SEND, data->chat_id, data->last_text);
}

static void prv_select_click(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  (void)context;
  ChatWindow *data = s_active;
  if (!data) {
    return;
  }
  switch (data->state) {
    case CHAT_REPLY:
    case CHAT_APPROVAL:
    case CHAT_AGENT_ERROR:
      prv_start_voice(data);
      break;
    case CHAT_FAILED:
      if (data->error_flag == FLAG_MAYBE_SENT) {
        if (data->chat_id[0] != '\0') {
          prv_start_voice(data);
        }
      } else {
        prv_retry(data);
      }
      break;
    default:
      break;
  }
}

static void prv_click_config_provider(void *context) {
  (void)context;
  window_single_click_subscribe(BUTTON_ID_SELECT, prv_select_click);
}

static void prv_apply_theme(Window *window) {
  ChatWindow *data = window_get_user_data(window);
  if (data && data->text_layer) {
    text_layer_set_text_color(data->text_layer, theme_text());
  }
}

static void prv_appear(Window *window) {
  ChatWindow *data = window_get_user_data(window);
  if (!data) {
    return;
  }
  theme_follow(window, prv_apply_theme);
  s_active = data;
  comm_set_handler(prv_on_message);
}

static void prv_unload(Window *window) {
  ChatWindow *data = window_get_user_data(window);
  if (!data) {
    return;
  }
  comm_cancel(data->req);
  if (s_active == data) {
    s_active = NULL;
  }
  if (s_voice_chat == data) {
    s_voice_chat = NULL;
  }
  comm_clear_handler(prv_on_message);
  if (data->text_layer) {
    text_layer_destroy(data->text_layer);
  }
  if (data->scroll) {
    scroll_layer_destroy(data->scroll);
  }
  if (data->status_bar) {
    status_bar_layer_destroy(data->status_bar);
  }
  window_destroy(window);
  free(data->reply);
  free(data->display);
  free(data);
}

static void prv_destroy_ui(ChatWindow *data) {
  if (data->text_layer) {
    text_layer_destroy(data->text_layer);
  }
  if (data->scroll) {
    scroll_layer_destroy(data->scroll);
  }
  if (data->status_bar) {
    status_bar_layer_destroy(data->status_bar);
  }
  if (data->window) {
    window_destroy(data->window);
  }
  free(data->reply);
  free(data->display);
  free(data);
}

static void prv_push(const char *question, const char *id, const char *title, bool open) {
  ChatWindow *data = calloc(1, sizeof(ChatWindow));
  if (!data) {
    if (open) {
      (void)comm_request(OP_OPEN, id, NULL);
    } else {
      (void)comm_request(OP_ASK, NULL, question);
    }
    return;
  }

  data->opened = open;
  data->error_flag = FLAG_NOT_SENT;
  if (open) {
    prv_copy(data->chat_id, sizeof(data->chat_id), id);
    prv_copy(data->title, sizeof(data->title), title);
    data->last_op = OP_OPEN;
    data->state = CHAT_LOADING;
  } else {
    prv_copy(data->last_text, sizeof(data->last_text), question);
    data->last_op = OP_ASK;
    data->state = CHAT_SENDING;
    data->vibrate = true;
  }

  data->window = window_create();
  if (!data->window) {
    prv_destroy_ui(data);
    if (open) {
      (void)comm_request(OP_OPEN, id, NULL);
    } else {
      (void)comm_request(OP_ASK, NULL, question);
    }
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
  if (!data->status_bar) {
    prv_destroy_ui(data);
    if (open) {
      (void)comm_request(OP_OPEN, id, NULL);
    } else {
      (void)comm_request(OP_ASK, NULL, question);
    }
    return;
  }
  layer_add_child(root, status_bar_layer_get_layer(data->status_bar));

  GRect scroll_frame =
      GRect(0, STATUS_BAR_LAYER_HEIGHT, bounds.size.w, bounds.size.h - STATUS_BAR_LAYER_HEIGHT);
  data->scroll = scroll_layer_create(scroll_frame);
  if (!data->scroll) {
    prv_destroy_ui(data);
    if (open) {
      (void)comm_request(OP_OPEN, id, NULL);
    } else {
      (void)comm_request(OP_ASK, NULL, question);
    }
    return;
  }
  layer_add_child(root, scroll_layer_get_layer(data->scroll));

  int16_t text_x = PBL_IF_RECT_ELSE(SIDE_INSET, 0);
  int16_t text_w = PBL_IF_RECT_ELSE((int16_t)(bounds.size.w - 2 * SIDE_INSET), bounds.size.w);
  data->text_layer = text_layer_create(GRect(text_x, 0, text_w, LAYOUT_MAX_HEIGHT));
  if (!data->text_layer) {
    prv_destroy_ui(data);
    if (open) {
      (void)comm_request(OP_OPEN, id, NULL);
    } else {
      (void)comm_request(OP_ASK, NULL, question);
    }
    return;
  }
  text_layer_set_background_color(data->text_layer, GColorClear);
  GFont font = fonts_get_system_font(bounds.size.w >= 200 ? FONT_KEY_GOTHIC_24 : FONT_KEY_GOTHIC_18);
  text_layer_set_font(data->text_layer, font);
  text_layer_set_text_alignment(data->text_layer,
                                PBL_IF_ROUND_ELSE(GTextAlignmentCenter, GTextAlignmentLeft));
  text_layer_set_overflow_mode(data->text_layer, GTextOverflowModeWordWrap);

  scroll_layer_add_child(data->scroll, text_layer_get_layer(data->text_layer));
#if defined(PBL_ROUND)
  text_layer_enable_screen_text_flow_and_paging(data->text_layer, SIDE_INSET);
  scroll_layer_set_paging(data->scroll, true);
#endif

  scroll_layer_set_context(data->scroll, data);
  scroll_layer_set_callbacks(data->scroll, (ScrollLayerCallbacks){
                                                .click_config_provider = prv_click_config_provider,
                                              });
  scroll_layer_set_click_config_onto_window(data->scroll, data->window);

  if (open) {
    prv_show_loading(data);
  } else {
    prv_show_sending(data);
  }

  window_stack_push(data->window, true);
  if (open) {
    prv_request(data, OP_OPEN, data->chat_id, NULL);
  } else {
    prv_request(data, OP_ASK, NULL, data->last_text);
  }
}

void chat_window_push_new(const char *text) {
  prv_push(text, NULL, NULL, false);
}

void chat_window_push_open(const char *id, const char *title) {
  prv_push(NULL, id, title, true);
}
