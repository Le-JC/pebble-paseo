#pragma once

typedef void (*VoiceHandler)(const char *text);

void voice_start(VoiceHandler handler);
void voice_deinit(void);
