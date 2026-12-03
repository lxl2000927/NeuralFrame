$ErrorActionPreference = 'Stop'
if ($env:NEURALFRAME_ZIG) {
    $zig = (Get-Command -Name $env:NEURALFRAME_ZIG -CommandType Application | Select-Object -First 1).Source
    $version = & $zig version
    if ($LASTEXITCODE -ne 0 -or $version -ne '0.14.1') {
        throw "Overlay builds require Zig 0.14.1. NEURALFRAME_ZIG reports '$version'."
    }
    return $zig
}

$appRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$relative = 'tools/zig-x86_64-windows-0.14.1/zig.exe'
$local = Join-Path $appRoot $relative
$shared = Join-Path (Join-Path $appRoot '../lab') $relative
if (!(Test-Path -LiteralPath $local -PathType Leaf) -and (Test-Path -LiteralPath $shared -PathType Leaf)) {
    return $shared
}
return $local
