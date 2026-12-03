#pragma once
#include <cstdint>

enum class frame_upload { unchanged, replace_pixels, create_texture };
constexpr frame_upload next_frame_upload(bool has_texture, uint32_t height, uint32_t uploaded,
                                         uint32_t next_height, uint32_t next_sequence) {
    if (!has_texture || height != next_height) return frame_upload::create_texture;
    return uploaded == next_sequence ? frame_upload::unchanged : frame_upload::replace_pixels;
}
