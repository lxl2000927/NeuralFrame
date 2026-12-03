#pragma once
#include <cstdint>

struct tuner_save_timer {
    uint64_t due = 0;
    constexpr void changed(uint64_t now) { due = now + 350; }
    constexpr bool take(uint64_t now, bool finished) {
        if (!due || (!finished && now < due)) return false;
        due = 0;
        return true;
    }
};
