#pragma once

namespace lab_profile {
inline HMODULE addon_module = nullptr;

inline std::wstring environment(const wchar_t *key) {
    wchar_t value[32768];
    DWORD size = GetEnvironmentVariableW(key, value, 32768);
    return size && size < 32768 ? std::wstring(value, size) : std::wstring();
}

inline std::wstring locate() {
#ifdef LAB_OVERLAY_SMOKE
    return environment(L"DLSS_LAB_SMOKE_PROFILE");
#else
    using dos_path = WCHAR *(WINAPI *)(const char *);
    auto convert = reinterpret_cast<dos_path>(GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "wine_get_dos_file_name"));
    if (convert) {
        wchar_t module[32768];
        DWORD size = GetModuleFileNameW(addon_module, module, 32768);
        if (!size || size >= 32768) return {};
        const auto locator = std::wstring(module, size) + L".profile";
        HANDLE file = CreateFileW(locator.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                                  nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (file != INVALID_HANDLE_VALUE) {
            char unix_path[4097] = {}; DWORD read = 0;
            bool valid = ReadFile(file, unix_path, sizeof(unix_path), &read, nullptr) && read > 0 &&
                         read < sizeof(unix_path) && unix_path[0] == '/' && !memchr(unix_path, 0, read);
            CloseHandle(file);
            WCHAR *mapped = valid ? convert(unix_path) : nullptr;
            if (!mapped) return {};
            std::wstring result(mapped);
            HeapFree(GetProcessHeap(), 0, mapped);
            return result;
        }
    }
    const auto roaming = environment(L"APPDATA");
    return roaming.empty() ? roaming : roaming + L"\\" LAB_PROFILE_W;
#endif
}
inline const std::wstring &directory() {
    static const auto profile = locate();
    return profile;
}
}
