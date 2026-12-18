$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$out = @{ build = $null; ubr = $null; hwSchMode = $null; adapters = $null; desktopWddm = $null }
try {
  $cv = Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction Stop
  $out.build = $cv.CurrentBuildNumber
  $out.ubr = $cv.UBR
} catch {}
try {
  $out.hwSchMode = (Get-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\GraphicsDrivers' -Name 'HwSchMode' -ErrorAction Stop).HwSchMode
} catch {}
try {
  $out.adapters = @(Get-CimInstance Win32_VideoController -ErrorAction Stop |
    Select-Object Name, PNPDeviceID, DriverVersion, AdapterCompatibility)
} catch {}

# Query only the desktop adapter's documented driver model. The package
# version and the maximum feature level of another GPU are not substitutes.
try {
  Add-Type -ErrorAction Stop -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class NeuralFrameDesktopAdapter {
  [StructLayout(LayoutKind.Sequential)]
  struct Adapter { public IntPtr dc; public uint handle, luidLow, luidHigh, sourceId; }
  [StructLayout(LayoutKind.Sequential)]
  struct Query { public uint handle, type; public IntPtr data; public uint size; }
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr window);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr window, IntPtr dc);
  [DllImport("gdi32.dll")] static extern int D3DKMTOpenAdapterFromHdc(ref Adapter adapter);
  [DllImport("gdi32.dll")] static extern int D3DKMTQueryAdapterInfo(ref Query query);
  [DllImport("gdi32.dll")] static extern int D3DKMTCloseAdapter(ref uint handle);

  public static int GetDriverModel() {
    const uint KMTQAITYPE_DRIVERVERSION = 13;
    IntPtr dc = GetDC(IntPtr.Zero);
    if (dc == IntPtr.Zero) return 0;
    try {
      var adapter = new Adapter { dc = dc };
      if (D3DKMTOpenAdapterFromHdc(ref adapter) != 0) return 0;
      try {
        IntPtr data = Marshal.AllocHGlobal(sizeof(int));
        try {
          var query = new Query { handle = adapter.handle, type = KMTQAITYPE_DRIVERVERSION,
            data = data, size = sizeof(int) };
          return D3DKMTQueryAdapterInfo(ref query) == 0 ? Marshal.ReadInt32(data) : 0;
        } finally { Marshal.FreeHGlobal(data); }
      } finally { D3DKMTCloseAdapter(ref adapter.handle); }
    } finally { ReleaseDC(IntPtr.Zero, dc); }
  }
}
'@
  $out.desktopWddm = [NeuralFrameDesktopAdapter]::GetDriverModel()
} catch {}
$out | ConvertTo-Json -Depth 4 -Compress
