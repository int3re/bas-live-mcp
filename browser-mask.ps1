$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Drawing
$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
$bytes = [Convert]::FromBase64String($payload.data)
$source = [IO.MemoryStream]::new($bytes, $false)
$result = [IO.MemoryStream]::new()
try {
    $image = [Drawing.Image]::FromStream($source, $false, $true)
    if ([long]$image.Width * $image.Height -gt 24000000) { throw 'size' }
    $canvas = [Drawing.Bitmap]::new($image.Width, $image.Height)
    $graphics = [Drawing.Graphics]::FromImage($canvas)
    $graphics.DrawImageUnscaled($image, 0, 0)
    $sx = $image.Width / $payload.clip.width
    $sy = $image.Height / $payload.clip.height
    foreach ($r in $payload.rects) {
        $x = [int][Math]::Floor($r[0] * $sx)
        $y = [int][Math]::Floor($r[1] * $sy)
        $w = [int][Math]::Ceiling($r[2] * $sx) - $x
        $h = [int][Math]::Ceiling($r[3] * $sy) - $y
        if ($w -lt 1 -or $h -lt 1) { throw 'mask' }
        $graphics.FillRectangle([Drawing.Brushes]::Black, $x, $y, $w, $h)
    }
    if ($payload.labels) {
        $font=[Drawing.Font]::new('Arial',11,[Drawing.FontStyle]::Bold)
        try {
            foreach ($label in $payload.labels) {
                $px=[int](($label.x-$payload.clip.x)*$sx)
                $py=[int](($label.y-$payload.clip.y)*$sy)
                $pw=[int]($label.width*$sx)
                $ph=[int]($label.height*$sy)
                $graphics.DrawRectangle([Drawing.Pens]::DeepSkyBlue,$px,$py,$pw,$ph)
                $px=[Math]::Max(0,[Math]::Min($canvas.Width-33,$px))
                $py=[Math]::Max(0,[Math]::Min($canvas.Height-21,$py))
                $graphics.FillRectangle([Drawing.Brushes]::MidnightBlue,$px,$py,33,21)
                $graphics.DrawString([string]([int]$label.id),$font,[Drawing.Brushes]::White,[single]$px,[single]$py)
            }
        } finally { $font.Dispose() }
    }
    $graphics.Dispose()
    $graphics = $null
    if ($payload.format -eq 'jpeg') {
        $codec = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
        $params = [Drawing.Imaging.EncoderParameters]::new(1)
        $params.Param[0] = [Drawing.Imaging.EncoderParameter]::new([Drawing.Imaging.Encoder]::Quality, [long]$payload.quality)
        $canvas.Save($result, $codec, $params)
    } else {
        $canvas.Save($result, [Drawing.Imaging.ImageFormat]::Png)
    }
    [Console]::Out.Write([Convert]::ToBase64String($result.ToArray()))
} finally {
    foreach ($resource in @($graphics,$params,$canvas,$image,$result,$source)) {
        if ($null -ne $resource) { $resource.Dispose() }
    }
}
