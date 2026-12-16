# Regenerates sample.wpost with Windows OLE32 structured storage through the
# classic OpenLiveWriter.Interop Storage wrapper, using the same stream names
# and encodings as PostEditorFile.SaveBlogPost. Synthetic content only.
# 以 Windows OLE32 與舊版 Storage 類別產生合成測試檔，不含任何真實資料。
# Run in 32-bit Windows PowerShell after building the classic solution:
#   C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe -File make-wpost.ps1
param(
    [string]$Interop = "$PSScriptRoot\..\..\..\..\src\managed\bin\Release\i386\Writer\OpenLiveWriter.Interop.dll",
    [string]$Out = "$PSScriptRoot\sample.wpost"
)
$ErrorActionPreference = 'Stop'
Add-Type -Path (Resolve-Path $Interop)
$ss = 'OpenLiveWriter.Interop.Com.StructuredStorage'
$create = [Enum]::Parse("$ss.StorageMode" -as [type], 'Create')
$utf16 = New-Object System.Text.UnicodeEncoding($false, $true)
$utf8 = New-Object System.Text.UTF8Encoding($true, $false)

function Put-Text($storage, $name, $value, $encoding) {
    $w = New-Object System.IO.StreamWriter($storage.OpenStream($name, $create, $true), $encoding)
    $w.Write($value); $w.Dispose()
}
function Put-Bytes($storage, $name, [byte[]]$bytes) {
    $s = $storage.OpenStream($name, $create, $true); $s.Write($bytes, 0, $bytes.Length); $s.Dispose()
}

$png = [Convert]::FromBase64String('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==')
$jpeg = [byte[]](0xFF,0xD8,0xFF,0xE0,0x00,0x10,0x4A,0x46,0x49,0x46,0x00,0x01,0xFF,0xD9)
$inline = [Guid]'3ef3aa3f-5560-4750-9c97-171b37d7f45a'
$linked = [Guid]'0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
$missing = [Guid]'11111111-2222-4333-8444-555555555555'

if (Test-Path $Out) { Remove-Item $Out }
$post = New-Object "$ss.Storage" ($Out, $create, $true)
try {
    $post.Clsid = [Guid]'23F4998B-67EB-450b-A41B-C978F5B4AE25'
    Put-Text $post 'DestinationBlogId' 'fixture-blog' $utf16
    Put-Text $post 'ServerSupportingFileDir' '' $utf16
    Put-Text $post 'Id' '123' $utf16
    Put-Text $post 'IsPage' '0' $utf16
    Put-Text $post 'Title' ('舊版文章 Legacy & <post>') $utf16
    Put-Text $post 'Keywords' 'rust, olw, ' $utf16
    Put-Text $post 'Exerpt' 'Synthetic excerpt' $utf16
    Put-Text $post 'Slug' 'legacy-post' $utf16
    Put-Text $post 'AuthorName' 'Fixture Author' $utf16
    Put-Text $post 'CommentPolicy' 'Open' $utf16
    Put-Text $post 'TrackbackPolicy' 'Unspecified' $utf16
    Put-Text $post 'Categories' '<?xml version="1.0" encoding="utf-8"?><Categories><Category Id="7" Name="新聞" Parent="" /><Category Id="9" Name="R&amp;D" Parent="7" /></Categories>' $utf8
    Put-Text $post 'NewCategories' '<?xml version="1.0" encoding="utf-8"?><Categories><Category Id="new" Name="Fresh" Parent="" /></Categories>' $utf8
    Put-Bytes $post 'DatePublished' ([BitConverter]::GetBytes([long]638400000000000000))
    Put-Bytes $post 'DatePublishedOverride' ([BitConverter]::GetBytes([long]0))
    $html = "<p>Hello 世界</p><p><a href=`"SUPPORTINGFILEREFERENCE://$linked/`"><img src=`"SupportingFileReference://$inline`" alt=`"x`"></a></p>" +
        "<p style=`"background:url(SupportingFileReference://$inline)`">again</p><img src=`"SupportingFileReference://$missing`">"
    Put-Text $post 'Contents' $html $utf8
    $files = $post.OpenStorage('SupportingFiles', $create, $true)
    foreach ($item in @(@($inline, 'image.png', $png), @($linked, 'photo large.jpg', $jpeg))) {
        $f = $files.OpenStorage([Guid]$item[0], $create, $true)
        Put-Text $f 'SupportingFileName' $item[1] $utf16
        Put-Bytes $f 'SupportingFileContents' $item[2]
        $f.Commit(); $f.Dispose()
    }
    $files.Commit(); $files.Dispose()
    $post.Commit()
} finally { $post.Dispose() }
"Wrote $Out"
