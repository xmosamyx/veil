# Draws the Veil shield and saves it as src\ui\veil.ico
Add-Type -AssemblyName System.Drawing
$bmp = New-Object Drawing.Bitmap 256, 256
$g = [Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$shield = New-Object Drawing.Drawing2D.GraphicsPath
$shield.AddLine(128, 14, 226, 50)
$shield.AddLine(226, 50, 226, 124)
$shield.AddBezier(226, 124, 226, 188, 184, 226, 128, 244)
$shield.AddBezier(128, 244, 72, 226, 30, 188, 30, 124)
$shield.AddLine(30, 124, 30, 50)
$shield.CloseFigure()
$g.FillPath((New-Object Drawing.SolidBrush ([Drawing.Color]::FromArgb(11, 107, 79))), $shield)
$pen = New-Object Drawing.Pen ([Drawing.Color]::White), 22
$pen.StartCap = $pen.EndCap = 'Round'; $pen.LineJoin = 'Round'
$g.DrawLines($pen, [Drawing.Point[]]@((New-Object Drawing.Point 82, 128), (New-Object Drawing.Point 116, 162), (New-Object Drawing.Point 176, 94)))
$ms = New-Object IO.MemoryStream
$bmp.Save($ms, [Drawing.Imaging.ImageFormat]::Png)
$png = $ms.ToArray()
$out = New-Object IO.MemoryStream
$w = New-Object IO.BinaryWriter $out
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]1)
$w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0)
$w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$png.Length); $w.Write([uint32]22)
$w.Write($png)
[IO.File]::WriteAllBytes((Join-Path $PSScriptRoot '..\src\ui\veil.ico'), $out.ToArray())
