$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
# Arguments are data in the child environment, never interpolated PowerShell.
$request = $env:ENHANCED_RUNTIME_QUERY | ConvertFrom-Json
$targets = @($request.executables | ForEach-Object { [IO.Path]::GetFullPath($_) })
$names = @($targets | ForEach-Object { [IO.Path]::GetFileName($_) })
$found = @()
$unreadable = @()
function Get-LimitedIdentity([uint32]$processId) {
  # Some games allow identity queries but deny the access used by CIM and Modules.
  if (-not ('NeuralFrameProcessIdentity' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class NeuralFrameProcessIdentity {
  [DllImport("kernel32.dll")]
  private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  private static extern bool QueryFullProcessImageName(IntPtr handle, uint flags, StringBuilder path, ref uint size);
  [DllImport("kernel32.dll")]
  private static extern bool GetProcessTimes(IntPtr handle, out long birth, out long exit, out long kernel, out long user);
  [DllImport("kernel32.dll")]
  private static extern bool CloseHandle(IntPtr handle);

  public static string Read(uint pid, out long birth) {
    birth = 0;
    IntPtr handle = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
    if (handle == IntPtr.Zero) return null;
    try {
      var path = new StringBuilder(32768);
      uint size = (uint)path.Capacity;
      long exit, kernel, user;
      if (!QueryFullProcessImageName(handle, 0, path, ref size) ||
          !GetProcessTimes(handle, out birth, out exit, out kernel, out user) || exit != 0) return null;
      return path.ToString();
    } finally { CloseHandle(handle); }
  }
}
'@
  }
  [long]$birth = 0
  $image = [NeuralFrameProcessIdentity]::Read($processId, [ref]$birth)
  if ($image) { return @{ path = $image; start = [DateTime]::FromFileTimeUtc($birth) } }
}
foreach ($item in Get-CimInstance Win32_Process) {
  if ($names -notcontains $item.Name) { continue }
  $image = $item.ExecutablePath
  $started = $item.CreationDate.ToUniversalTime()
  if (-not $image) {
    $identity = $null
    try { $identity = Get-LimitedIdentity $item.ProcessId } catch {}
    if (-not $identity) {
      $unreadable += @{ pid = $item.ProcessId; name = $item.Name }
      continue
    }
    $image = $identity.path
    $started = $identity.start
  }
  if ($targets -notcontains $image) { continue }
  $modules = @()
  $moduleError = $null
  try {
    $proc = Get-Process -Id $item.ProcessId -ErrorAction Stop
    $started = $proc.StartTime.ToUniversalTime()
    $modules = @(foreach ($module in $proc.Modules) {
      @{ path = $module.FileName; name = $module.ModuleName }
    })
    # A failed enumeration may return no modules instead of throwing.
    if ($proc.HasExited) { continue }
    if ($proc.Modules.Count -eq 0) { $moduleError = 'access_denied' }
  } catch { $moduleError = 'access_denied_or_exited' }
  $found += @{ pid = $item.ProcessId; exe = $image; startedAt = $started.ToString('o'); processBirth = $started.ToFileTimeUtc().ToString(); modules = $modules; moduleError = $moduleError }
}
@{ processes = $found; unreadable = $unreadable } | ConvertTo-Json -Depth 5 -Compress
