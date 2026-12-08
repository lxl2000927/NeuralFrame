// SPDX-License-Identifier: MIT
// Exact Chromium UI from the app, transported as interactive pixels. This add-on
// does NOT implement NVIDIA DLSS. The automatic per-build adapter delegates real
// settings to RenoDX's original UI callback; unsupported masks/models stay off.

#include "panel-frame.hpp"
#include <winsock2.h>
#include <imgui.h>
#include <reshade.hpp>
#include <array>
#include <vector>
#include <deque>
#include <string>
#include <unordered_map>
#include <memory>
#include <algorithm>
#include <cstring>
#include "live-controls.hpp"
#include "renodx-ui-bridge.hpp"
#include "feeder-controls.hpp"
#include "status-badge.hpp"
#include "overlay-hotkey.hpp"
#ifdef LAB_RENODX_PROBE
#include "renodx-ui-probe.hpp"
#endif

extern "C" __declspec(dllexport) const char *NAME = "NeuralFrame Overlay";
extern "C" __declspec(dllexport) const char *DESCRIPTION = "F8: compact panel. Keep NeuralFrame open. The game's input is held while the panel is open. Automatic experimental RenoDX v4.7 bridge controls original NR settings; exact binary required. Original ReShade/RenoDX windows remain available.";
extern "C" __declspec(dllexport) const char *AUTHOR = "DLSS 5 Swapper";
extern "C" void lab_imgui_vec2(void *, float *, float *);
static_assert(IMGUI_VERSION_NUM == 19250, "Revalidate the ReShade/ImGui ABI before changing SDKs");

namespace {
constexpr uint32_t frame_magic = 0x31464c44, input_magic = 0x31494c44;
constexpr uint32_t panel_width = 534, max_height = 1600, max_frame = panel_width * max_height * 4 + 24;
struct input_packet { uint32_t magic = input_magic, action; int32_t x, y, value; };
static_assert(sizeof(input_packet) == 20);

class connection {
    HANDLE pipe = INVALID_HANDLE_VALUE;
    SOCKET tcp = INVALID_SOCKET;
    bool winsock = false, connecting = false;
    ULONGLONG connect_deadline = 0;
    size_t write_offset = 0;
    OVERLAPPED read_op = {}, write_op = {};
    bool reading = false, writing = false;
    std::array<unsigned char, 65536> read_buffer;
    std::vector<unsigned char> incoming;
    std::deque<std::vector<unsigned char>> outgoing;
    std::vector<unsigned char> write_buffer;
    ULONGLONG retry_at = 0;
    bool connect() {
        if (GetTickCount64() < retry_at) return false;
        retry_at = GetTickCount64() + 1000;
        const auto &directory = lab_profile::directory();
        if (directory.empty()) return false;
        auto filename = directory + L"\\overlay-bridge.endpoint";
        HANDLE file = CreateFileW(filename.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (file == INVALID_HANDLE_VALUE) return false;
        char endpoint[48] = {}; DWORD count = 0;
        bool valid = ReadFile(file, endpoint, sizeof(endpoint), &count, nullptr) && count >= 32 && count < sizeof(endpoint);
        CloseHandle(file);
        if (!valid) return false;
        const char *token = endpoint + count - 32;
        for (unsigned i = 0; i < 32; ++i)
            if (!((token[i] >= '0' && token[i] <= '9') || (token[i] >= 'a' && token[i] <= 'f'))) return false;
        if (count == 32) {
            std::wstring name = L"\\\\.\\pipe\\" LAB_PROFILE_W L"-overlay-";
            name.append(token, token+32);
            pipe = CreateFileW(name.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, nullptr);
            if (pipe == INVALID_HANDLE_VALUE) return false;
        } else {
            if (count < 39 || count > 43 || memcmp(endpoint, "tcp4 ", 5) || token[-1] != ' ') return false;
            unsigned port = 0;
            for (const char *p = endpoint + 5; p < token - 1; ++p) {
                if (*p < '0' || *p > '9') return false;
                port = port * 10 + (*p - '0');
            }
            if (!port || port > 65535 || !open_tcp(port)) return false;
            outgoing.emplace_back(token, token+32);
        }
        // A legacy Lab understands this as an unrelated frame ACK and ignores
        // it. Never send new status packets before the peer opts into them.
        send(0, 0, 0, 0x4c414234);
        return true;
    }
    bool open_tcp(unsigned port) {
        if (!winsock) {
            WSADATA data;
            if (WSAStartup(MAKEWORD(2, 2), &data)) return false;
            winsock = true;
        }
        tcp = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
        if (tcp == INVALID_SOCKET) return false;
        u_long nonblocking = 1;
        if (ioctlsocket(tcp, FIONBIO, &nonblocking)) { disconnect(); return false; }
        sockaddr_in address = {};
        address.sin_family = AF_INET;
        address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        address.sin_port = htons(static_cast<u_short>(port));
        if (::connect(tcp, reinterpret_cast<sockaddr *>(&address), sizeof(address)) == SOCKET_ERROR) {
            if (WSAGetLastError() != WSAEWOULDBLOCK) { disconnect(); return false; }
            connecting = true;
            connect_deadline = GetTickCount64() + 3000;
        }
        return true;
    }
    void poll_tcp() {
        if (connecting) {
            fd_set ready, failed;
            FD_ZERO(&ready); FD_SET(tcp, &ready); FD_ZERO(&failed); FD_SET(tcp, &failed);
            timeval now = {};
            const int result = select(0, nullptr, &ready, &failed, &now);
            if (result < 0 || FD_ISSET(tcp, &failed) || GetTickCount64() >= connect_deadline) { disconnect(); return; }
            if (!result) return;
            connecting = false;
        }
        for (unsigned i = 0; i < 8; ++i) {
            if (write_buffer.empty()) {
                if (outgoing.empty()) break;
                write_buffer = std::move(outgoing.front());
                outgoing.pop_front();
            }
            int count = ::send(tcp, reinterpret_cast<const char *>(write_buffer.data() + write_offset),
                               static_cast<int>(write_buffer.size() - write_offset), 0);
            if (count == SOCKET_ERROR && WSAGetLastError() == WSAEWOULDBLOCK) break;
            if (count <= 0) { disconnect(); return; }
            write_offset += count;
            if (write_offset < write_buffer.size()) break;
            write_buffer.clear(); write_offset = 0;
        }
        for (unsigned i = 0; i < 64; ++i) {
            int count = recv(tcp, reinterpret_cast<char *>(read_buffer.data()), static_cast<int>(read_buffer.size()), 0);
            if (count == SOCKET_ERROR && WSAGetLastError() == WSAEWOULDBLOCK) return;
            if (count <= 0) { disconnect(); return; }
            if (!consume(static_cast<DWORD>(count))) return;
        }
    }
    bool consume(DWORD count) {
        if (incoming.size() + count > max_frame + 65536) { disconnect(); return false; }
        incoming.insert(incoming.end(), read_buffer.begin(), read_buffer.begin() + count);
        while (incoming.size() >= 24) {
            uint32_t h[6]; memcpy(h, incoming.data(), 24);
            if (h[0] == 0x31484c44 && h[1] == 1 && (h[2] == 1 || h[2] == 3 || h[2] == 7 || h[2] == 15) && !h[3] && !h[4] && !h[5]) {
                live_peer = true; nr_peer = h[2] >= 7; feed_peer = h[2] == 15;
                incoming.erase(incoming.begin(), incoming.begin() + 24); continue;
            }
            if (h[0] == 0x31434c44 && h[1] == 1) {
                if (!live_peer) { disconnect(); return false; }
                float value; memcpy(&value, &h[5], 4);
                if (commands.size() >= 128) { disconnect(); return false; }
                commands.push_back({h[2], h[3], h[4], value});
                incoming.erase(incoming.begin(), incoming.begin() + 24); continue;
            }
            if (h[0] != frame_magic || h[1] != 1 || h[3] != panel_width || !h[4] || h[4] > max_height || h[5] != h[3] * h[4] * 4) { disconnect(); return false; }
            if (incoming.size() < h[5] + 24) break;
            pixels.assign(incoming.begin() + 24, incoming.begin() + h[5] + 24); height = h[4]; sequence = h[2];
            incoming.erase(incoming.begin(), incoming.begin() + h[5] + 24);
            send(0, 0, 0, static_cast<int32_t>(sequence));
        }
        return true;
    }
public:
    std::vector<unsigned char> pixels;
    std::vector<lab_live::command> commands;
    uint32_t height = 0, sequence = 0;
    bool live_peer = false, nr_peer = false, feed_peer = false;
    connection() { read_op.hEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr); write_op.hEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr); }
    ~connection() { disconnect(); if (winsock) WSACleanup(); CloseHandle(read_op.hEvent); CloseHandle(write_op.hEvent); }
    bool connected() const { return pipe != INVALID_HANDLE_VALUE || tcp != INVALID_SOCKET; }
    void disconnect() {
        if (tcp != INVALID_SOCKET) { closesocket(tcp); tcp = INVALID_SOCKET; }
        if (pipe != INVALID_HANDLE_VALUE) {
            CancelIoEx(pipe, nullptr);
            DWORD ignored;
            if (reading) GetOverlappedResult(pipe, &read_op, &ignored, TRUE);
            if (writing) GetOverlappedResult(pipe, &write_op, &ignored, TRUE);
            CloseHandle(pipe); pipe = INVALID_HANDLE_VALUE;
        }
        connecting = reading = writing = live_peer = nr_peer = feed_peer = false;
        write_buffer.clear(); write_offset = 0;
        incoming.clear(); outgoing.clear(); commands.clear(); pixels.clear(); sequence = height = 0;
    }
    void send(uint32_t action, int32_t x, int32_t y, int32_t value = 0) {
        if (!connected()) return;
        if (action == 6 && !live_peer) { action = 3; x = y = -1; }
        if (action == 1 && !outgoing.empty() && outgoing.back().size() == 20 && outgoing.back()[4] == 1) outgoing.pop_back();
        if (outgoing.size() >= 64) { disconnect(); return; }
        input_packet packet = {input_magic, action, x, y, value};
        const auto bytes = reinterpret_cast<const unsigned char *>(&packet);
        outgoing.emplace_back(bytes, bytes + sizeof(packet));
    }
    void status(const std::string &json) {
#ifdef LAB_OVERLAY_SMOKE
        char live[2]; if (!GetEnvironmentVariableA("DLSS_LAB_SMOKE_LIVE", live, 2)) return;
#endif
        if (!connected() || !live_peer || json.size() > 60000 || outgoing.size() > 32) return;
        uint32_t h[2] = {0x31534c44, static_cast<uint32_t>(json.size())};
        std::vector<unsigned char> packet(8 + json.size());
        memcpy(packet.data(), h, 8); memcpy(packet.data() + 8, json.data(), json.size());
        outgoing.push_back(std::move(packet));
    }
    void poll() {
        if (!connected() && !connect()) return;
        if (tcp != INVALID_SOCKET) { poll_tcp(); return; }
        DWORD count;
        if (writing) {
            if (!GetOverlappedResult(pipe, &write_op, &count, FALSE)) { if (GetLastError() != ERROR_IO_INCOMPLETE) disconnect(); }
            else { writing = false; if (count != write_buffer.size()) disconnect(); }
        }
        if (!connected()) return;
        for (unsigned sent = 0; sent < 8 && !writing && !outgoing.empty(); ++sent) {
            write_buffer = outgoing.front(); outgoing.pop_front(); ResetEvent(write_op.hEvent);
            if (!WriteFile(pipe, write_buffer.data(), static_cast<DWORD>(write_buffer.size()), &count, &write_op)) {
                if (GetLastError() == ERROR_IO_PENDING) writing = true; else { disconnect(); return; }
            } else if (count != write_buffer.size()) { disconnect(); return; }
        }
        // Never wait for Lab on the render thread. Each call has bounded work.
        for (unsigned i = 0; i < 64; ++i) {
            if (reading) {
                if (!GetOverlappedResult(pipe, &read_op, &count, FALSE)) { if (GetLastError() != ERROR_IO_INCOMPLETE) disconnect(); return; }
                reading = false;
                if (!count || !consume(count)) return;
            }
            DWORD available = 0;
            if (!PeekNamedPipe(pipe, nullptr, 0, nullptr, &available, nullptr)) { disconnect(); return; }
            if (!available) return;
            ResetEvent(read_op.hEvent);
            if (!ReadFile(pipe, read_buffer.data(), std::min<DWORD>(available, read_buffer.size()), &count, &read_op)) {
                if (GetLastError() == ERROR_IO_PENDING) reading = true; else disconnect();
                return;
            }
            if (!count || !consume(count)) return;
        }
    }
};

struct surface {
    lab_hotkey::binding hotkey;
    feed_live::controls feed;
    connection bridge;
    reshade::api::resource texture = {};
    reshade::api::resource_view view = {};
    uint32_t uploaded = 0, texture_height = 0;
    reshade::api::resource staging = {};
    reshade::api::fence upload_done = {};
    uint64_t submission = 0;
    bool synchronous_uploads = false;
    bool dragging = false, focused = false, hovered = false;
    int last_x = -9999, last_y = -9999;
    bool moving = false;
    lab_live::controls live;
    nr_live::controls nr;
    ULONGLONG telemetry_at = 0;
    std::string last_status;
    // Draw size as a multiple of the panel's own pixels. Read from
    // ReShade.ini on the first frame and written back when a drag ends.
    bool sizing = false;
    // Where the corner sat relative to the pointer when the drag began, so
    // the panel does not jump by the width of the grip on the first press.
    float grab = 0.f;
};
std::unordered_map<reshade::api::effect_runtime *, std::unique_ptr<surface>> surfaces;
bool registered = false;
// Whether the panel is up, and where and how big it is, belong to the person
// rather than to a swapchain. Games that create and tear down D3D12 devices -
// a throwaway one to query capabilities, then the real one, and every mode
// change after that - destroy the effect runtime under us, and a per-runtime
// flag meant the panel closed itself every time. Reported against a WinGDK
// title whose log shows five device creations in 1.2 seconds.
bool panel_open = false;
// One card for the process, for the same reason the panel's own state is: a
// game that tears its D3D12 device down and builds another must not take the
// person's badge with it.
lab_badge::badge status_card;
// Whether the neural pass is actually running right now. RenoDX answers when it
// is the consumer; otherwise the Feeder does, and only when it is really
// feeding rather than merely loaded.
// RenoDX's own hotkey (F6) flips the neural pass without our knowing: the value
// we hold comes from its UI dispatch, and that only runs while its page is
// being drawn. RenoDX does keep the truth in ReShade's config, which is in
// memory and readable every frame, so that is what the card follows - with the
// UI value used when it is the one that moved last.
struct neural_state {
  int config = -1;          // NeuralUplift as last read
  bool from_config = false; // which source moved most recently
  bool value = false;
  ULONGLONG next_poll = 0;
  float last_field = -1.f;
};
neural_state neural;

template<class Runtime> bool neural_running(Runtime *runtime, const surface &s) {
  const auto &nr = s.nr.fields[2];   // "Enable DLSS Neural Rendering"
  const bool have_field = s.nr.active && nr.seen;
  if (have_field && nr.value != neural.last_field) { neural.last_field = nr.value; neural.value = nr.value != 0.f; neural.from_config = false; }
  if (GetTickCount64() >= neural.next_poll) {
    neural.next_poll = GetTickCount64() + 200;
    int uplift = 0;
    if (reshade::get_config_value(runtime, "RenoDX.DLSS5", "NeuralUplift", uplift)) {
      if (uplift != neural.config) { neural.config = uplift; neural.value = uplift != 0; neural.from_config = true; }
    } else if (!have_field) {
      // No RenoDX at all: the Feeder is the consumer, and only when it is
      // really feeding rather than merely loaded.
      neural.value = s.feed.feeding;
    }
  }
  if (!have_field && neural.config < 0) neural.value = s.feed.feeding;
  return neural.value;
}
ImVec2 panel_position = ImVec2(32, 32);
float panel_scale = 0.f;
constexpr float min_scale = 0.75f, max_scale = 2.5f;
// Stored as a whole percentage so it survives ReShade's own int handling
// and stays readable to anyone who opens ReShade.ini.
float load_scale(reshade::api::effect_runtime *runtime) {
    int percent = 0;
    if (!reshade::get_config_value(runtime, "DLSS5Swapper", "PanelScale", percent) || percent <= 0) return 1.f;
    return std::clamp(percent / 100.f, min_scale, max_scale);
}
void save_scale(reshade::api::effect_runtime *runtime, float scale) {
    reshade::set_config_value(runtime, "DLSS5Swapper", "PanelScale", int(scale * 100.f + 0.5f));
}
ImVec2 vector_call(ImVec2 (*fn)()) { ImVec2 result; lab_imgui_vec2(reinterpret_cast<void *>(fn), &result.x, &result.y); return result; }
void release_texture(reshade::api::effect_runtime *runtime, surface &s) {
    if (!s.texture.handle) return;
    runtime->get_command_queue()->flush_immediate_command_list();
    runtime->get_command_queue()->wait_idle();
    auto device = runtime->get_device();
    if (s.staging.handle) device->destroy_resource(s.staging);
    if (s.upload_done.handle) device->destroy_fence(s.upload_done);
    s.staging = {}; s.upload_done = {}; s.submission = 0; s.texture_height = 0;
    if (s.view.handle) device->destroy_resource_view(s.view);
    device->destroy_resource(s.texture); s.texture = {}; s.view = {}; s.uploaded = 0;
}
bool create_upload_fence(reshade::api::device *device, reshade::api::fence &fence) {
#ifdef LAB_OVERLAY_SMOKE
    if (GetEnvironmentVariableW(L"DLSS_LAB_SMOKE_NO_FENCE", nullptr, 0)) {
        reshade::log::message(reshade::log::level::info, "LAB_SMOKE_FENCE_UNAVAILABLE");
        return false;
    }
#endif
    return device->create_fence(0, reshade::api::fence_flags::none, &fence);
}
// Submit the replacement pixels on the render queue, after prior draws using
// this texture. Keep the previous frame visible if the upload buffer is busy.
bool update_surface(reshade::api::effect_runtime *runtime, surface &s, const reshade::api::subresource_data &data) {
    using namespace reshade::api;
    auto device = runtime->get_device();
    auto queue = runtime->get_command_queue();
    auto cmd = queue->get_immediate_command_list();
    const auto shader = resource_usage::shader_resource, dest = resource_usage::copy_dest;
    if (device->check_capability(device_caps::update_texture_region_command)) {
        cmd->barrier(s.texture, shader, dest);
        cmd->update_texture_region(data, s.texture, 0);
        cmd->barrier(s.texture, dest, shader);
        return true;
    }
    if (device->get_api() == device_api::d3d12 || device->get_api() == device_api::vulkan) {
        if (!device->check_capability(device_caps::copy_buffer_to_texture)) return false;
        if (s.submission && device->get_completed_fence_value(s.upload_done) < s.submission) return false;
        const uint32_t pitch = (panel_width * 4 + 255) & ~255u;
        const uint64_t size = uint64_t(pitch) * s.texture_height;
        if (!s.upload_done.handle && !s.synchronous_uploads)
            s.synchronous_uploads = !create_upload_fence(device, s.upload_done);
        if (!s.staging.handle && !device->create_resource(resource_desc(size, memory_heap::upload, resource_usage::copy_source),
                nullptr, resource_usage::copy_source, &s.staging)) return false;
        void *pixels = nullptr;
        if (!device->map_buffer_region(s.staging, 0, size, map_access::write_only, &pixels)) return false;
        for (uint32_t row = 0; row < s.texture_height; ++row)
            memcpy(static_cast<uint8_t *>(pixels) + row * pitch, static_cast<const uint8_t *>(data.data) + row * data.row_pitch, panel_width * 4);
        device->unmap_buffer_region(s.staging);
        cmd->barrier(s.texture, shader, dest);
        cmd->copy_buffer_to_texture(s.staging, 0, pitch / 4, s.texture_height, s.texture, 0);
        cmd->barrier(s.texture, dest, shader);
        queue->flush_immediate_command_list();
        if (!s.synchronous_uploads && queue->signal(s.upload_done, ++s.submission)) return true;
        // A Vulkan device may not enable timeline semaphores. Finish the copy
        // before the next frame reuses staging, including after a failed signal.
        s.synchronous_uploads = true;
        s.submission = 0;
        queue->wait_idle();
        return true;
    }
    // Legacy immediate APIs (D3D9/10/11 and OpenGL) serialize the upload
    // with preceding draws and manage resource states internally.
    device->update_texture_region(data, s.texture, 0);
    return true;
}
void destroy(reshade::api::effect_runtime *runtime) {
    auto it = surfaces.find(runtime);
    if (it == surfaces.end()) return;
    release_texture(runtime, *it->second); surfaces.erase(it);
}
surface &state_for(reshade::api::effect_runtime *runtime) {
    auto &ptr = surfaces[runtime]; if (!ptr) ptr = std::make_unique<surface>();
    return *ptr;
}
void draw(reshade::api::effect_runtime *runtime) {
    auto &s = state_for(runtime); auto &bridge = s.bridge;
    bridge.poll();
    if (s.live.dirty) { s.live.discover(runtime); s.last_status.clear(); }
    for (const auto &command : bridge.commands) {
        // 50 is the card, and it is answered here rather than in any of the
        // three control sets: it belongs to this add-on, not to a consumer.
        if (command.id == 50) {
            if (command.kind == 1 && (command.value == 0.f || command.value == 1.f)) status_card.set(command.value != 0.f);
            continue;
        }
        const bool applied = command.id >= 301 ? (bridge.feed_peer && s.feed.accept(s.live.epoch,command)) : command.id >= 101 ? (bridge.nr_peer && s.nr.accept(s.live.epoch, command)) : s.live.apply(runtime, command);
#ifdef LAB_OVERLAY_SMOKE
        if (applied) reshade::log::message(reshade::log::level::info, "LAB_LIVE_COMMAND_APPLIED");
#endif
        s.last_status.clear();
    }
    bridge.commands.clear();
#ifdef LAB_OVERLAY_SMOKE
    // The isolated host has no app to connect to, and the whole point of a smoke
    // run is to see what the bridge makes of the RenoDX build beside it.
    s.nr.tick(runtime);
#endif
    if (bridge.connected() && bridge.nr_peer) s.nr.tick(runtime);
    if (bridge.connected() && bridge.feed_peer) s.feed.tick(runtime->get_device()->get_api()==reshade::api::device_api::d3d11);
    if (bridge.connected() && bridge.live_peer && GetTickCount64() >= s.telemetry_at) {
        s.telemetry_at = GetTickCount64() + 200;
        auto json = s.live.status(runtime);
        // The app's panel draws the switch for this, so it has to be told what
        // the switch currently is - otherwise the tick is a guess.
        json.pop_back(); json += std::string(",\"badge\":") + (status_card.shown ? "true" : "false") + "}";
        if (bridge.nr_peer) { json.pop_back(); json += s.nr.json() + "}"; }
        if (bridge.feed_peer) { json.pop_back(); json += s.feed.json() + "}"; }
        if (json != s.last_status) {
#ifdef LAB_OVERLAY_SMOKE
            reshade::log::message(reshade::log::level::info,("LAB_STATUS epoch="+std::to_string(s.live.epoch)+" size="+std::to_string(json.size())).c_str());
#endif
            bridge.status(json); s.last_status = json;
        }
    }
    if (!bridge.connected() || bridge.pixels.empty()) {
        release_texture(runtime, s); s.dragging = s.focused = s.hovered = false; s.last_status.clear();
        ImGui::TextWrapped("NeuralFrame must remain open. Waiting for the shared panel design (one test game at a time)...");
        return;
    }
    const auto upload = next_frame_upload(s.texture.handle != 0, s.texture_height, s.uploaded, bridge.height, bridge.sequence);
    if (upload != frame_upload::unchanged) {
        using namespace reshade::api;
        subresource_data pixels = {bridge.pixels.data(), panel_width * 4, panel_width * bridge.height * 4};
        if (upload == frame_upload::replace_pixels) {
            if (update_surface(runtime, s, pixels)) s.uploaded = bridge.sequence;
            if (!s.texture.handle) return;
        } else {
            release_texture(runtime, s);
            const resource_desc desc(panel_width, bridge.height, 1, 1, format::r8g8b8a8_unorm, 1, memory_heap::default_, resource_usage::shader_resource | resource_usage::copy_dest);
            auto device = runtime->get_device();
            if (!device->create_resource(desc, &pixels, resource_usage::shader_resource, &s.texture) ||
                !device->create_resource_view(s.texture, resource_usage::shader_resource, resource_view_desc(format::r8g8b8a8_unorm), &s.view)) {
                release_texture(runtime, s);
                ImGui::TextUnformatted("The renderer could not create the panel surface.");
                return;
            }
            s.texture_height = bridge.height;
            s.uploaded = bridge.sequence;
        }
    }
    const auto origin = vector_call(imgui_function_table_instance()->GetCursorScreenPos);
    if (panel_scale <= 0.f) panel_scale = load_scale(runtime);
    const float width = panel_width * panel_scale, drawn = bridge.height * panel_scale;
    // The panel's own pixels are still 1:1 with what the app drew; only the
    // rectangle they are stretched into changes, so fonts and sliders never
    // inherit ReShade's font or scaling.
    ImGui::InvisibleButton("##lab-shared-panel", ImVec2(width, drawn));
    ImGui::GetWindowDrawList()->AddImage(ImTextureRef(static_cast<ImTextureID>(s.view.handle)), origin, ImVec2(origin.x + width, origin.y + drawn));
    const auto &io = ImGui::GetIO();
    const bool hovered = ImGui::IsItemHovered();
    // Back into the panel's own coordinates: the app knows nothing about the
    // size it is being drawn at, and a click has to land where it looks.
    const int x = static_cast<int>((io.MousePos.x - origin.x) / panel_scale), y = static_cast<int>((io.MousePos.y - origin.y) / panel_scale);
    // A grip in the bottom right corner, drawn over the panel's own pixels.
    // Dragging it sets the size; ReShade.ini remembers it for this game.
    //
    // It is a hit test rather than a second ImGui item: the panel's own
    // invisible button is submitted first and covers this corner, so it takes
    // the press and holds ActiveId, and any later item over the same pixels is
    // then refused - the grip could be hovered but never dragged. The title bar
    // is picked out of the same button the same way, a few lines below.
    const float grip = 20.f;
    const ImVec2 corner(origin.x + width, origin.y + drawn);
    const bool over_grip = hovered && io.MousePos.x >= corner.x - grip && io.MousePos.y >= corner.y - grip;
    const bool on_grip = over_grip || s.sizing;
    if (on_grip) ImGui::SetMouseCursor(ImGuiMouseCursor_ResizeNWSE);
    auto *list = ImGui::GetWindowDrawList();
    const ImU32 ink = on_grip ? IM_COL32(255, 255, 255, 220) : IM_COL32(255, 255, 255, 90);
    for (int i = 1; i <= 3; ++i) {
        const float step = i * 5.f;
        list->AddLine(ImVec2(corner.x - step, corner.y - 2.f), ImVec2(corner.x - 2.f, corner.y - step), ink, 1.5f);
    }
    // Never let it grow past the screen: the grip lives in the panel's bottom
    // right corner, and a panel taller than the display would take the grip off
    // with it, leaving no way to make it small again.
    const float fits = std::min(io.DisplaySize.x / panel_width, io.DisplaySize.y / float(bridge.height));
    const float ceiling = std::max(min_scale, std::min(fits, max_scale));
    if (panel_scale > ceiling) panel_scale = ceiling;
    if (s.sizing) {
        // Held: the pointer keeps the drag even when it runs ahead of the
        // corner and leaves the panel, which is what a fast drag does.
        if (!ImGui::IsMouseDown(ImGuiMouseButton_Left)) { s.sizing = false; save_scale(runtime, panel_scale); }
        else {
            // Follow the corner the pointer is actually dragging, along the
            // diagonal, so the panel keeps its shape.
            const float wanted = (io.MousePos.x + s.grab - origin.x) / panel_width;
            panel_scale = std::clamp(wanted, min_scale, ceiling);
        }
    } else if (over_grip && ImGui::IsMouseClicked(ImGuiMouseButton_Left)) {
        s.sizing = true;
        s.grab = corner.x - io.MousePos.x;
    }
    if (s.sizing || on_grip) return;
    if (hovered && y < 52 && x < 320 && ImGui::IsMouseClicked(ImGuiMouseButton_Left)) s.moving = true;
    if (s.moving) {
        if (!ImGui::IsMouseDown(ImGuiMouseButton_Left)) s.moving = false;
        else { panel_position.x += io.MouseDelta.x; panel_position.y += io.MouseDelta.y; }
        return;
    }
    if ((hovered || s.dragging || s.hovered) && (x != s.last_x || y != s.last_y)) {
        bridge.send(1, std::clamp(x, -8192, 8192), std::clamp(y, -8192, 8192)); s.last_x = x; s.last_y = y;
    }
    s.hovered = hovered;
    if (ImGui::IsMouseClicked(ImGuiMouseButton_Left)) {
        s.focused = hovered;
        if (hovered) { s.dragging = true; bridge.send(2, x, y); }
    }
    if (s.dragging && !ImGui::IsMouseDown(ImGuiMouseButton_Left)) { bridge.send(3, std::clamp(x, -8192, 8192), std::clamp(y, -8192, 8192)); s.dragging = false; }
    if (hovered && io.MouseWheel != 0) bridge.send(4, x, y, std::clamp(int(io.MouseWheel * 100), -1200, 1200));
    if (s.focused) {
        const ImGuiKey keys[] = {ImGuiKey_Tab, ImGuiKey_LeftArrow, ImGuiKey_RightArrow, ImGuiKey_UpArrow, ImGuiKey_DownArrow, ImGuiKey_Space, ImGuiKey_Enter};
        for (int i = 0; i < 7; ++i) if (ImGui::IsKeyPressed(keys[i])) bridge.send(5, 0, 0, i == 0 && io.KeyShift ? 7 : i);
        if (bridge.nr_peer) {
            if (ImGui::IsKeyPressed(ImGuiKey_Backspace)) bridge.send(5, 0, 0, 8);
            if (ImGui::IsKeyPressed(ImGuiKey_Delete)) bridge.send(5, 0, 0, 9);
            if (io.KeyCtrl && ImGui::IsKeyPressed(ImGuiKey_A)) bridge.send(5, 0, 0, 10);
            if (!io.KeyCtrl && !io.KeyAlt && !io.KeyShift) {
                for (int i = 0; i < 10; ++i)
                    if (ImGui::IsKeyPressed(static_cast<ImGuiKey>(ImGuiKey_0 + i)) || ImGui::IsKeyPressed(static_cast<ImGuiKey>(ImGuiKey_Keypad0 + i))) bridge.send(5, 0, 0, 11 + i);
                if (ImGui::IsKeyPressed(ImGuiKey_Period) || ImGui::IsKeyPressed(ImGuiKey_KeypadDecimal)) bridge.send(5, 0, 0, 21);
                if (ImGui::IsKeyPressed(ImGuiKey_Minus) || ImGui::IsKeyPressed(ImGuiKey_KeypadSubtract)) bridge.send(5, 0, 0, 22);
            }
        }
    }
#ifdef LAB_OVERLAY_SMOKE
    static bool logged = false;
    if (!logged) { reshade::log::message(reshade::log::level::info, "LAB_SMOKE_SHARED_SURFACE_DRAWN"); logged = true; }
#endif
}
void reloaded(reshade::api::effect_runtime *runtime) { state_for(runtime).live.dirty = true; }
void controls(reshade::api::effect_runtime *runtime) {
    auto &s = state_for(runtime);
    ImGui::TextWrapped("Optional compact overlay. Choose its hotkey on the Overlay page in NeuralFrame (default F8). Home keeps the original tools available.");
    if (ImGui::Button("Open compact overlay")) { panel_open = true; runtime->open_overlay(false, reshade::api::input_source::none); }
    ImGui::TextWrapped("Keep NeuralFrame open. Drag the panel header to move it. Escape closes only the compact panel. While the panel is open the game receives no mouse or keyboard input.");
    ImGui::TextWrapped("The compact panel automatically connects to a verified RenoDX build using an experimental adapter. It redirects RenoDX's UI dispatch temporarily; unsupported builds are refused. Original settings are saved by RenoDX.");
}
void compact_draw(reshade::api::effect_runtime *runtime) {
#ifdef LAB_RENODX_PROBE
    nr_probe::tick(runtime);
#endif
    auto &s = state_for(runtime);
#ifdef LAB_OVERLAY_SMOKE
    panel_open = true; panel_position = ImVec2(0, 0);
    // The card is what this run is here to exercise: the text measurement in it
    // is the call that crashed two games, so the smoke host must reach it.
    status_card.shown = true; status_card.loaded = true;
#endif
    status_card.load(runtime);
    // Drawn at the end of every path, not the start: the last window submitted
    // is the topmost one, and the card must never end up beneath the panel.
    // It follows the mouse only while ReShade is holding it - our panel, or its
    // own overlay on Home; otherwise the pointer belongs to the game.
    struct card_guard {
        reshade::api::effect_runtime *runtime; const surface &s;
        ~card_guard() {
            status_card.draw(neural_running(runtime, s), panel_open || ImGui::GetIO().WantCaptureMouse);
            status_card.save(runtime);
        }
    } card{ runtime, s };
    // Moving and resizing it is only possible while the panel is up, because
    // that is the only time ReShade is holding the mouse anyway. The card never
    // asks for input of its own and never blocks the game's.
    s.hotkey.poll();
    if (s.hotkey.pressed(runtime)) panel_open = !panel_open;
    if (panel_open && runtime->is_key_pressed(VK_ESCAPE)) { panel_open = false; runtime->block_input_next_frame(); }
    if (!panel_open) {
        if (s.bridge.connected()) { s.bridge.send(6, 0, 0); s.bridge.poll(); s.bridge.disconnect(); }
        release_texture(runtime, s); s.dragging = s.moving = s.focused = false; s.last_status.clear(); return;
    }
    auto &io = ImGui::GetIO();
#ifndef LAB_OVERLAY_SMOKE
    io.MouseDrawCursor = true;
#endif
    // ReShade holds the game's input for as long as its own overlay is up, and
    // an open panel means the same here: the camera must not follow the mouse,
    // or a slider cannot be judged against one fixed shot. Blocking only while
    // the pointer sat over the panel swung the view away the moment it left.
    // Escape and the hotkey still arrive: ReShade keeps reading input for
    // itself while it withholds it from the game.
    runtime->block_input_next_frame();
    if (panel_scale <= 0.f) panel_scale = load_scale(runtime);
    const float height = std::min(float(s.bridge.height ? s.bridge.height : 806) * panel_scale, std::max(120.f, io.DisplaySize.y));
    const float window_width = panel_width * panel_scale;
    panel_position.x = std::clamp(panel_position.x, 0.f, std::max(0.f, io.DisplaySize.x - window_width));
    panel_position.y = std::clamp(panel_position.y, 0.f, std::max(0.f, io.DisplaySize.y - height));
    ImGui::SetNextWindowDockID(0, ImGuiCond_Always);
    ImGui::SetNextWindowPos(panel_position, ImGuiCond_Always);
    ImGui::SetNextWindowSize(ImVec2(window_width, height), ImGuiCond_Always);
    ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(0, 0));
    ImGui::PushStyleVar(ImGuiStyleVar_WindowBorderSize, 0.f);
    if (ImGui::Begin("##DLSSLabCompact", nullptr, ImGuiWindowFlags_NoTitleBar | ImGuiWindowFlags_NoResize | ImGuiWindowFlags_NoCollapse | ImGuiWindowFlags_NoDocking | ImGuiWindowFlags_NoBackground | ImGuiWindowFlags_NoSavedSettings)) {
        draw(runtime);
    }
    ImGui::End(); ImGui::PopStyleVar(2);
}
}
extern "C" __declspec(dllexport) bool AddonInit(HMODULE addon, HMODULE reshade_module) {
    if (registered) return true;
    lab_profile::addon_module = addon;
    if (!reshade::register_addon(addon, reshade_module)) return false;
    reshade::register_overlay("NeuralFrame", controls);
    reshade::register_event<reshade::addon_event::destroy_effect_runtime>(destroy);
    reshade::register_event<reshade::addon_event::reshade_reloaded_effects>(reloaded);
    reshade::register_event<reshade::addon_event::reshade_overlay>(compact_draw);
    registered = true;
    reshade::log::message(reshade::log::level::debug, "NeuralFrame shared surface registered. RenoDX UI adapter connects automatically, is experimental and hash-pinned. Keep NeuralFrame open.");
    return true;
}
extern "C" __declspec(dllexport) void AddonUninit(HMODULE addon, HMODULE reshade_module) {
    if (!registered) return;
    reshade::unregister_event<reshade::addon_event::reshade_overlay>(compact_draw);
    reshade::unregister_event<reshade::addon_event::destroy_effect_runtime>(destroy);
    reshade::unregister_event<reshade::addon_event::reshade_reloaded_effects>(reloaded);
    reshade::unregister_overlay("NeuralFrame", controls);
    while (!surfaces.empty()) destroy(surfaces.begin()->first);
    reshade::unregister_addon(addon, reshade_module); registered = false;
}
