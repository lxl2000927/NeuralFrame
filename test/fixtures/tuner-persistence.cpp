#include "../../overlay/zh-cn-overlay.cpp"

// Capture the native ReShade configuration writes without a game or ImGui context.
extern "C" void *zh_measure_hook(void *original) { return original; }
static std::string native_ini;
extern "C" __declspec(dllexport) void ReShadeSetConfigValue(
    void *, reshade::api::effect_runtime *, const char *section, const char *key, const char *value) {
    ini_set_kv(native_ini, section, key, value);
}
int main(int argc, char **argv) {
    g_consumer_ini_w = L"ReShade.ini";
    g_feed_cfg_w = L"dlss5-feed.cfg";
    g_tuner.is_host64 = true;
    if (argc > 1 && std::string(argv[1]) == "budget") {
        reload_tuner_from_disk();
        native_ini = read_utf8_file_w(g_consumer_ini_w);
        const auto budget = ini_get_str(native_ini, "RenoDX.DLSS5", "NRMaxWorksets");
        g_tuner.intensity = 1.25f;
        persist_tuner_to_disk();
        g_tuner.is_host64 = false;
        reshade::internal::get_reshade_module_handle(GetModuleHandleW(nullptr));
        persist_tuner_to_disk();
        return ini_get_str(native_ini, "RenoDX.DLSS5", "NRIntensity") == "1.25" &&
               ini_get_str(native_ini, "RenoDX.DLSS5", "NRMaxWorksets") == budget ? 0 : 4;
    }
    if (argc > 1) {
        reload_tuner_from_disk();
        return std::abs(g_tuner.intensity - 1.49f) < 0.001f ? 0 : 1;
    }
    for (unsigned i = 0; i < 100; ++i) {
        g_tuner.intensity = 0.5f + i / 100.0f;
        pending_tuner_save.changed(GetTickCount64());
        flush_tuner_settings(false);
        if (file_exists_w(g_consumer_ini_w)) return 2;
    }
    flush_tuner_settings(true);
    return file_exists_w(g_consumer_ini_w) ? 0 : 3;
}
