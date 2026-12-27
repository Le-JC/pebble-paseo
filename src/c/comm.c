#include "comm.h"

#include <string.h>

static MessageHandler s_handler = NULL;
static bool s_ready = false;
static uint32_t s_req = 0;

static bool s_waiting = false;
static uint32_t s_wait_req = 0;
static int32_t s_wait_op = 0;
static char s_id[64];
static char s_text[512];
static AppTimer *s_wait_timer = NULL;

static bool s_sending = false;
static uint32_t s_send_req = 0;
static int32_t s_send_op = 0;

// The outbox holds one message. The latest request made meanwhile goes out after it.
static bool s_queued = false;
static uint32_t s_queued_req = 0;
static int32_t s_queued_op = 0;

static void prv_copy_string(char *dst, size_t size, const char *src) {
  size_t len = 0;
  if (src) {
    len = strlen(src);
    if (len >= size) {
      len = size - 1;
    }
    memcpy(dst, src, len);
  }
  dst[len] = '\0';
}

static int32_t prv_tuple_int(const DictionaryIterator *iter, uint32_t key) {
  Tuple *tuple = dict_find(iter, key);
  if (!tuple) {
    return 0;
  }
  if (tuple->type == TUPLE_UINT) {
    switch (tuple->length) {
      case 1:
        return (int32_t)tuple->value->uint8;
      case 2:
        return (int32_t)tuple->value->uint16;
      case 4:
        return (int32_t)tuple->value->uint32;
      default:
        return 0;
    }
  }
  if (tuple->type == TUPLE_INT) {
    switch (tuple->length) {
      case 1:
        return (int32_t)tuple->value->int8;
      case 2:
        return (int32_t)tuple->value->int16;
      case 4:
        return tuple->value->int32;
      default:
        return 0;
    }
  }
  return 0;
}

static const char *prv_tuple_string(const DictionaryIterator *iter, uint32_t key) {
  Tuple *tuple = dict_find(iter, key);
  if (tuple && tuple->type == TUPLE_CSTRING && tuple->length > 0) {
    return tuple->value->cstring;
  }
  return "";
}

static void prv_report_error(uint32_t req, int32_t op, bool send_timeout) {
  if (op == OP_CANCEL || req != s_req) {
    return;
  }

  Message message = {0};
  message.op = OP_ERROR;
  message.req = (int32_t)req;
  message.id = "";
  message.title = "";
  message.sub = "";

  if (send_timeout && (op == OP_ASK || op == OP_SEND)) {
    message.flag = FLAG_MAYBE_SENT;
    message.text = "No answer from the phone. Check Paseo before sending again.";
  } else {
    message.flag = FLAG_NOT_SENT;
    message.text = connection_service_peek_pebble_app_connection()
                       ? "Could not reach the phone app."
                       : "Phone not connected.";
  }

  if (s_handler) {
    s_handler(&message);
  }
}

static void prv_send_request(uint32_t req, int32_t op, const char *id, const char *text) {
  if (s_sending) {
    s_queued = true;
    s_queued_req = req;
    s_queued_op = op;
    return;
  }

  DictionaryIterator *iter = NULL;
  AppMessageResult result = app_message_outbox_begin(&iter);
  if (result != APP_MSG_OK || !iter) {
    prv_report_error(req, op, false);
    return;
  }

  (void)dict_write_int32(iter, MESSAGE_KEY_Op, op);
  (void)dict_write_int32(iter, MESSAGE_KEY_Req, (int32_t)req);
  if (id && id[0] != '\0') {
    (void)dict_write_cstring(iter, MESSAGE_KEY_Id, id);
  }
  if (text && text[0] != '\0') {
    (void)dict_write_cstring(iter, MESSAGE_KEY_Text, text);
  }
  (void)dict_write_end(iter);

  s_sending = true;
  s_send_req = req;
  s_send_op = op;

  result = app_message_outbox_send();
  if (result != APP_MSG_OK) {
    s_sending = false;
    prv_report_error(req, op, false);
  }
}

static void prv_send_queued(void) {
  if (!s_queued) {
    return;
  }
  s_queued = false;
  // s_id and s_text belong to the latest request; CANCEL uses neither.
  bool cancel = s_queued_op == OP_CANCEL;
  prv_send_request(s_queued_req, s_queued_op, cancel ? "" : s_id, cancel ? "" : s_text);
}

static void prv_cancel_wait_timer(void) {
  if (s_wait_timer) {
    app_timer_cancel(s_wait_timer);
    s_wait_timer = NULL;
  }
}

static void prv_wait_timeout(void *data) {
  (void)data;
  s_wait_timer = NULL;
  if (!s_waiting || s_ready) {
    return;
  }
  uint32_t req = s_wait_req;
  int32_t op = s_wait_op;
  s_waiting = false;
  prv_report_error(req, op, false);
}

static void prv_inbox_received(DictionaryIterator *iter, void *context) {
  (void)context;

  int32_t op = prv_tuple_int(iter, MESSAGE_KEY_Op);
  if (op == OP_READY) {
    s_ready = true;
    prv_cancel_wait_timer();
    if (s_waiting) {
      uint32_t req = s_wait_req;
      int32_t wait_op = s_wait_op;
      s_waiting = false;
      prv_send_request(req, wait_op, s_id, s_text);
    }
    return;
  }

  int32_t req = prv_tuple_int(iter, MESSAGE_KEY_Req);
  if (req != (int32_t)s_req) {
    return;
  }

  Message message = {0};
  message.op = op;
  message.req = req;
  message.index = prv_tuple_int(iter, MESSAGE_KEY_Index);
  message.total = prv_tuple_int(iter, MESSAGE_KEY_Total);
  message.flag = prv_tuple_int(iter, MESSAGE_KEY_Flag);
  message.id = prv_tuple_string(iter, MESSAGE_KEY_Id);
  message.title = prv_tuple_string(iter, MESSAGE_KEY_Title);
  message.sub = prv_tuple_string(iter, MESSAGE_KEY_Sub);
  message.text = prv_tuple_string(iter, MESSAGE_KEY_Text);

  if (s_handler) {
    s_handler(&message);
  }
}

static void prv_inbox_dropped(AppMessageResult reason, void *context) {
  (void)reason;
  (void)context;
}

static void prv_outbox_sent(DictionaryIterator *iter, void *context) {
  (void)iter;
  (void)context;
  s_sending = false;
  prv_send_queued();
}

static void prv_outbox_failed(DictionaryIterator *iter, AppMessageResult reason,
                              void *context) {
  (void)iter;
  (void)context;
  if (!s_sending) {
    return;
  }
  uint32_t req = s_send_req;
  int32_t op = s_send_op;
  s_sending = false;
  prv_report_error(req, op, reason == APP_MSG_SEND_TIMEOUT);
  prv_send_queued();
}

void comm_init(void) {
  s_handler = NULL;
  s_ready = false;
  s_req = 0;
  s_waiting = false;
  s_sending = false;
  s_queued = false;
  s_wait_timer = NULL;

  app_message_register_inbox_received(prv_inbox_received);
  app_message_register_inbox_dropped(prv_inbox_dropped);
  app_message_register_outbox_sent(prv_outbox_sent);
  app_message_register_outbox_failed(prv_outbox_failed);
  (void)app_message_open(1024, 1024);
}

void comm_set_handler(MessageHandler handler) {
  s_handler = handler;
}

void comm_clear_handler(MessageHandler handler) {
  if (s_handler == handler) {
    s_handler = NULL;
  }
}

uint32_t comm_request(int op, const char *id, const char *text) {
  s_req += 1;
  uint32_t req = s_req;
  prv_copy_string(s_id, sizeof(s_id), id);
  prv_copy_string(s_text, sizeof(s_text), text);
  prv_cancel_wait_timer();
  s_waiting = false;

  if (s_ready) {
    prv_send_request(req, op, s_id, s_text);
  } else {
    s_waiting = true;
    s_wait_req = req;
    s_wait_op = op;
    s_wait_timer = app_timer_register(15000, prv_wait_timeout, NULL);
  }
  return req;
}

void comm_cancel(uint32_t req) {
  if (req != s_req) {
    return;
  }
  prv_cancel_wait_timer();
  s_waiting = false;
  if (s_ready) {
    s_req += 1;
    prv_send_request(s_req, OP_CANCEL, "", "");
  }
}
