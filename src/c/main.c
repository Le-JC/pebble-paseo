#include <pebble.h>

#include "chat_window.h"
#include "comm.h"
#include "menu_window.h"
#include "theme.h"
#include "voice.h"

static AppTimer *s_quick_timer = NULL;
static Window *s_menu = NULL;

static void prv_on_quick_voice(const char *text) {
  if (text) {
    chat_window_push_new(text);
  } else if (window_stack_get_top_window() == s_menu) {
    // Nothing was said. A voice error message, when there is one, stays on screen instead.
    window_stack_pop_all(false);
  }
}

static void prv_quick_voice_timer(void *data) {
  (void)data;
  s_quick_timer = NULL;
  voice_start(prv_on_quick_voice);
}

static void prv_deinit(void) {
  if (s_quick_timer) {
    app_timer_cancel(s_quick_timer);
    s_quick_timer = NULL;
  }
  voice_deinit();
  theme_deinit();
}

int main(void) {
  comm_init();
  theme_init();

  if (launch_reason() == APP_LAUNCH_QUICK_LAUNCH) {
    menu_window_push_animated(false);
    s_menu = window_stack_get_top_window();
    s_quick_timer = app_timer_register(50, prv_quick_voice_timer, NULL);
  } else {
    menu_window_push();
  }

  app_event_loop();
  prv_deinit();
  return 0;
}
