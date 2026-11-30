param(
  [Parameter(Mandatory = $true)]
  [string]$ImagePath,
  [ValidateSet(0, 90, 180, 270)]
  [int]$Rotation = 0,
  [switch]$TitleBlock
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
Add-Type -AssemblyName System.Runtime.WindowsRuntime

[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
[void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
[void][Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and
  $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await-WinRt($operation, [Type]$resultType) {
  $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($operation))
  $task.Wait()
  return $task.Result
}

$language = New-Object Windows.Globalization.Language 'zh-Hans-CN'
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
if ($null -eq $engine) {
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
}
if ($null -eq $engine) {
  throw 'No Windows OCR language pack is available.'
}

$fullPath = [System.IO.Path]::GetFullPath($ImagePath)
$temporaryPath = $null
$sourceWidth = $null
$sourceHeight = $null
$crop = $null

if ($Rotation -ne 0 -or $TitleBlock) {
  Add-Type -AssemblyName System.Drawing
  $source = [System.Drawing.Image]::FromFile($fullPath)
  $sourceWidth = $source.Width
  $sourceHeight = $source.Height
  if ($Rotation -eq 90) {
    $source.RotateFlip([System.Drawing.RotateFlipType]::Rotate90FlipNone)
  } elseif ($Rotation -eq 180) {
    $source.RotateFlip([System.Drawing.RotateFlipType]::Rotate180FlipNone)
  } elseif ($Rotation -eq 270) {
    $source.RotateFlip([System.Drawing.RotateFlipType]::Rotate270FlipNone)
  }
  $prepared = $source
  if ($TitleBlock) {
    $cropX = [int]($prepared.Width * 0.56)
    $cropY = [int]($prepared.Height * 0.84)
    $cropWidth = $prepared.Width - $cropX
    $cropHeight = $prepared.Height - $cropY
    $cropRect = New-Object System.Drawing.Rectangle $cropX, $cropY, $cropWidth, $cropHeight
    $crop = $source.Clone($cropRect, $source.PixelFormat)
    $scale = 2
    $prepared = New-Object System.Drawing.Bitmap ($cropWidth * $scale), ($cropHeight * $scale)
    $graphics = [System.Drawing.Graphics]::FromImage($prepared)
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.DrawImage($crop, 0, 0, $prepared.Width, $prepared.Height)
    $graphics.Dispose()
    $crop.Dispose()
    $crop = [PSCustomObject]@{
      x = $cropX
      y = $cropY
      width = $cropWidth
      height = $cropHeight
      scale = $scale
    }
  }
  $temporaryPath = [System.IO.Path]::Combine(
    [System.IO.Path]::GetTempPath(),
    ('duitu-ocr-' + [guid]::NewGuid().ToString('N') + '.png')
  )
  $prepared.Save($temporaryPath, [System.Drawing.Imaging.ImageFormat]::Png)
  if ($prepared -ne $source) { $prepared.Dispose() }
  $source.Dispose()
  $fullPath = $temporaryPath
}
$file = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($fullPath)) ([Windows.Storage.StorageFile])
$stream = Await-WinRt ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$result = Await-WinRt ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])

$lines = @($result.Lines | ForEach-Object {
  $line = $_
  $words = @($line.Words | ForEach-Object {
    [PSCustomObject]@{
      text = $_.Text
      x = [math]::Round($_.BoundingRect.X, 2)
      y = [math]::Round($_.BoundingRect.Y, 2)
      width = [math]::Round($_.BoundingRect.Width, 2)
      height = [math]::Round($_.BoundingRect.Height, 2)
    }
  })
  [PSCustomObject]@{
    text = $line.Text
    words = $words
  }
})

[PSCustomObject]@{
  language = $engine.RecognizerLanguage.LanguageTag
  width = $decoder.PixelWidth
  height = $decoder.PixelHeight
  sourceWidth = $sourceWidth
  sourceHeight = $sourceHeight
  rotation = $Rotation
  titleBlockCrop = $crop
  lines = $lines
} | ConvertTo-Json -Depth 6 -Compress

if ($temporaryPath -and (Test-Path -LiteralPath $temporaryPath)) {
  Remove-Item -LiteralPath $temporaryPath -Force
}
