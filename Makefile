CC            := gcc
FFMPEG_CFLAGS := $(shell pkg-config --cflags libavcodec libswscale libswresample libavformat libavutil 2>/dev/null)
CFLAGS        := -fPIC -O2 -Wall -Wextra $(FFMPEG_CFLAGS) -I/usr/include/ffmpeg
LDFLAGS       := -shared -ldl -lm -lpthread

TARGET  := build/libcorru.so
SRCS    := $(wildcard src/*.c)
OBJS    := $(patsubst src/%.c,build/%.o,$(SRCS))

.PHONY: all clean

all: $(TARGET)

$(TARGET): $(OBJS)
	@mkdir -p $(dir $@)
	$(CC) -o $@ $(OBJS) $(LDFLAGS)

build/%.o: src/%.c src/corru_internal.h
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -c -o $@ $<

clean:
	rm -rf build
