# Only x64 PE32+ images with no pre-existing certificate table.
param([Parameter(Mandatory)][string]$Original, [Parameter(Mandatory)][string]$Signed)
$ErrorActionPreference = 'Stop'
$a = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $Original).Path)
$b = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $Signed).Path)
$pe = [BitConverter]::ToInt32($a, 60)
$opt = $pe + 24
$dir = $opt + 112 + 4 * 8
if ([BitConverter]::ToUInt32($a,$pe) -ne 0x4550 -or [BitConverter]::ToUInt16($a,$opt) -ne 0x20b -or
    [BitConverter]::ToUInt64($a,$dir) -ne 0) { throw 'Expected an unsigned PE32+ input' }
$start = [BitConverter]::ToUInt32($b,$dir)
$size = [BitConverter]::ToUInt32($b,($dir+4))
if ($start -ne ([Math]::Ceiling($a.Length/8)*8) -or $size -lt 8 -or ($start+$size) -ne $b.Length) {
    throw 'Unexpected certificate table extent'
}
# Signing can change only the checksum, security directory and final alignment padding.
[Array]::Clear($a,($opt+64),4)
[Array]::Clear($b,($opt+64),4)
[Array]::Clear($b,$dir,8)
for ($i=$a.Length; $i -lt $start; $i++) { if ($b[$i]) { throw 'Invalid alignment padding' } }
$sha = [Security.Cryptography.SHA256]::Create()
try {
    if ([Convert]::ToBase64String($sha.ComputeHash($a)) -cne [Convert]::ToBase64String($sha.ComputeHash($b,0,$a.Length))) {
        throw 'Signed payload differs from the reviewed build'
    }
} finally { $sha.Dispose() }
