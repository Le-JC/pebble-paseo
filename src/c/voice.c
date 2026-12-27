#include "voice.h"

#include <pebble.h>

#include "message_window.h"

static DictationSession *s_session = NULL;
static bool s_running = false;
static VoiceHandler s_handler = NULL;

static void prv_deliver(const char *text) {
  VoiceHandler handler = s_handler;
  s_handler = NULL;
  s_running = false;
  if (handler) {
    handler(text);
  }
}

static void prv_deliver_with_message(const char *message) {
  VoiceHandler handler = s_handler;
  s_handler = NULL;
  s_running = false;
  message_window_push(message);
  if (handler) {
    handler(NULL);
  }
}

static void prv_on_status(DictationSession *session, DictationSessionStatus status,
                          char *transcription, void *context) {
  (void)session;
  (void)context;

  switch (status) {
    case DictationSessionStatusSuccess:
      if (transcription && transcription[0] != '\0') {
        prv_deliver(transcription);
      } else {
        prv_deliver(NULL);
      }
      break;
    case DictationSessionStatusFailureConnectivityError:
      prv_deliver_with_message("Voice input needs a phone connection.");
      break;
    case DictationSessionStatusFailureDisabled:
      prv_deliver_with_message("Turn on voice input in the Pebble app.");
      break;
    case DictationSessionStatusFailureInternalError:
      prv_deliver_with_message("Voice input failed. Try again.");
      break;
    case DictationSessionStatusFailureTranscriptionRejected:
    case DictationSessionStatusFailureTranscriptionRejectedWithError:
    case DictationSessionStatusFailureSystemAborted:
    case DictationSessionStatusFailureNoSpeechDetected:
    case DictationSessionStatusFailureRecognizerError:
    default:
      prv_deliver(NULL);
      break;
  }
}

void voice_start(VoiceHandler handler) {
  if (s_running) {
    return;
  }

  if (!s_session) {
    s_session = dictation_session_create(512, prv_on_status, NULL);
    if (!s_session) {
      message_window_push("Voice input is not available.");
      if (handler) {
        handler(NULL);
      }
      return;
    }
    dictation_session_enable_confirmation(s_session, true);
  }

  s_handler = handler;
  s_running = true;
  if (dictation_session_start(s_session) != DictationSessionStatusSuccess) {
    prv_deliver_with_message("Voice input failed. Try again.");
  }
}

void voice_deinit(void) {
  if (s_session) {
    dictation_session_destroy(s_session);
    s_session = NULL;
  }
  s_running = false;
  s_handler = NULL;
}
