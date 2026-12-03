#include "../../overlay/panel-frame.hpp"
#include "../../overlay/tuner-save.hpp"

#ifdef TEST_TEXTURE
static_assert(next_frame_upload(false, 0, 0, 806, 0) == frame_upload::create_texture);
static_assert(next_frame_upload(true, 806, 1, 806, 1) == frame_upload::unchanged);
static_assert(next_frame_upload(true, 806, 1, 806, 2) == frame_upload::replace_pixels);
static_assert(next_frame_upload(true, 806, 1, 960, 2) == frame_upload::create_texture);
#else
constexpr bool persists_last_edit() {
    tuner_save_timer timer;
    unsigned saved = 0;
    for (unsigned value = 1; value <= 100; ++value) {
        timer.changed(value * 16);
        if (timer.take(value * 16, false)) return false;
        if (value == 100 && timer.take(value * 16, true)) saved = value;
    }
    if (saved != 100 || timer.take(1700, true)) return false;
    timer.changed(2000);
    return !timer.take(2349, false) && timer.take(2350, false) && !timer.take(3000, true);
}
static_assert(persists_last_edit());
#endif
