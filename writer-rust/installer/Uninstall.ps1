param([string]$Root, [string]$Version, [string]$Shortcut, [string]$RegistryKey, [string]$Uninstaller,
      [string[]]$Files, [switch]$Verify)

$ErrorActionPreference = 'Stop'
if (!$Verify) {
    Add-Type -AssemblyName System.Windows.Forms
    $chinese = [Globalization.CultureInfo]::CurrentUICulture.TwoLetterISOLanguageName -eq 'zh'
    $prompt = if ($chinese) { "解除安裝 Writer Rust $Version？文庫與設定會保留。" }
              else { "Uninstall Writer Rust $Version? Your library and settings will be kept." }
    if ([Windows.Forms.MessageBox]::Show($prompt, 'Writer Rust', 'OKCancel', 'Question') -ne 'OK') { return }
}

$mutex = [Threading.Mutex]::new($false, "Local\WriterRustSetup-$Version")
$locked = $false
try {
    try { $locked = $mutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { throw [IO.IOException]::new('Another setup or uninstall is running for this version.') }
    $target = Join-Path $Root $Version
    foreach ($directory in @((Split-Path -Parent $Root), $Root, $target)) {
        if (!(Test-Path -LiteralPath $directory)) { break }
        $item = Get-Item -LiteralPath $directory -Force
        if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw [IO.IOException]::new('Uninstall requires a regular install directory.')
        }
    }
    if (Test-Path -LiteralPath $target) {
        if ((Test-Path -LiteralPath (Join-Path $target 'portable.flag')) -or
            (Test-Path -LiteralPath (Join-Path $target 'Data'))) {
            throw [IO.IOException]::new('This folder contains a portable library.')
        }
        $installed = foreach ($name in $Files) {
            $path = Join-Path $target $name
            if (Test-Path -LiteralPath $path) {
                $item = Get-Item -LiteralPath $path -Force
                if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                    throw [IO.IOException]::new('An installed file has been replaced with a directory or link.')
                }
                $path
            }
        }
        # WriterRust.exe comes first. A running executable stops removal before the docs are deleted.
        foreach ($path in $installed) { [IO.File]::Delete($path) }
    }
    if (Test-Path -LiteralPath $Shortcut) { [IO.File]::Delete($Shortcut) }
    if (Test-Path -LiteralPath $RegistryKey) { Remove-Item -LiteralPath $RegistryKey }
    [IO.File]::Delete($Uninstaller)
    if (!(Get-ChildItem -LiteralPath $target -Force | Select-Object -First 1)) {
        [IO.Directory]::Delete($target)
    }
} catch {
    if ($Verify) { throw }
    $message = if ($chinese) { '解除安裝未完成。請關閉 Writer Rust 後重試。' }
               else { 'Uninstall did not complete. Close Writer Rust and try again.' }
    [void][Windows.Forms.MessageBox]::Show("$message`n`n$($_.Exception.Message)", 'Writer Rust', 'OK', 'Error')
    exit 1
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
