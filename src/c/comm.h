#pragma once

#include <pebble.h>
#include <stdint.h>

typedef enum {
  OP_ASK = 1,
  OP_SEND = 2,
  OP_LIST = 3,
  OP_OPEN = 4,
  OP_ARCHIVE = 5,
  OP_CANCEL = 6,
  OP_CHAT = 10,
  OP_REPLY = 11,
  OP_STATE = 12,
  OP_ITEM = 13,
  OP_DONE = 14,
  OP_ERROR = 15,
  OP_READY = 16
} Op;

// Flag values on STATE (0 done, 1 working, 2 needs approval, 3 agent error)
// and ITEM (0 idle, 1 working, 2 approval, 3 error) messages.
typedef enum {
  FLAG_IDLE = 0,
  FLAG_WORKING = 1,
  FLAG_APPROVAL = 2,
  FLAG_ERROR = 3
} StatusFlag;

// Flag values on ERROR messages.
typedef enum {
  FLAG_NOT_SENT = 0,
  FLAG_MAYBE_SENT = 1
} ErrorFlag;

typedef struct {
  int32_t op, req, index, total, flag;
  const char *id, *title, *sub, *text;
} Message;

typedef void (*MessageHandler)(const Message *message);

void comm_init(void);
void comm_set_handler(MessageHandler handler);
void comm_clear_handler(MessageHandler handler);
uint32_t comm_request(int op, const char *id, const char *text);
// Cancels the request unless a newer one already replaced it.
void comm_cancel(uint32_t req);
