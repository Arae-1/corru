CC            := gcc
FFMPEG_CFLAGS := $(shell pkg-config --cflags libavcodec libswscale libswresample libavformat libavutil 2>/dev/null)
CFLAGS        := -shared -fPIC -O2 -Wall -Wextra $(FFMPEG_CFLAGS) -I/usr/include/ffmpeg
LDFLAGS       := -ldl -lm -lpthread

TARGET  := build/libcorru.so
SRCS    := src/corru_hooks.c

.PHONY: all clean

all: $(TARGET)

$(TARGET): $(SRCS)
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -o $@ $< $(LDFLAGS)

clean:
	rm -rf build
