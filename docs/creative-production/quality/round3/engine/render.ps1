param(
    [Parameter(Mandatory)][string]$FilePath,
    [Parameter(Mandatory)][string]$Out
)
$ErrorActionPreference = 'Stop'
$clock = [Diagnostics.Stopwatch]::StartNew()
if (-not (Test-Path -LiteralPath $FilePath -PathType Leaf)) {
    throw "PowerPoint file does not exist: $FilePath"
}
$FilePath = (Get-Item -LiteralPath $FilePath).FullName
$Out = [IO.Directory]::CreateDirectory($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Out)).FullName

function Get-ShapeTextBounds($shape, [string]$key) {
    if ($shape.Type -eq 6) {
        foreach ($child in $shape.GroupItems) {
            Get-ShapeTextBounds $child "$key/$($child.Id)"
        }
    } elseif ($shape.HasTable -eq -1) {
        $table = $shape.Table
        for ($row=1; $row -le $table.Rows.Count; ++$row) {
            for ($col=1; $col -le $table.Columns.Count; ++$col) {
                Get-ShapeTextBounds $table.Cell($row,$col).Shape "$key/$row,$col"
            }
        }
    } elseif ($shape.HasTextFrame -eq -1 -and $shape.TextFrame.HasText -eq -1) {
        $range = $shape.TextFrame2.TextRange
        [ordered]@{
            id = $key
            text = $range.Text
            box = @($shape.Left, $shape.Top, $shape.Width, $shape.Height)
            textBox = @($range.BoundLeft, $range.BoundTop, $range.BoundWidth, $range.BoundHeight)
            rotation = $shape.Rotation
        }
    }
}

function Export-DeckReadOnly {
    $app = New-Object -ComObject PowerPoint.Application
    try {
        # Read-only, untitled copy, no window. Never close another presentation or quit the application.
        $deck = $app.Presentations.Open($FilePath, -1, -1, 0)
        try {
            $pages = foreach ($slide in $deck.Slides) {
                $number = $slide.SlideIndex
                $slide.Export((Join-Path $Out "$number.png"), 'PNG', 1280, 720)
                [ordered]@{
                    slide = $number
                    texts = @(foreach ($shape in $slide.Shapes) {
                        Get-ShapeTextBounds $shape "$($shape.Id)"
                    })
                }
            }
            [ordered]@{
                powerPointVersion = $app.Version
                pageSizePt = @($deck.PageSetup.SlideWidth, $deck.PageSetup.SlideHeight)
                slides = @($pages)
            }
        } finally {
            $deck.Close()
            [void][Runtime.InteropServices.Marshal]::ReleaseComObject($deck)
        }
    } finally {
        [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app)
    }
}

$mutex = [Threading.Mutex]::new($false, 'Local\Guoling.Q15.PowerPoint.Render')
$ownsMutex = $false
try {
    $queuedAt = $clock.ElapsedMilliseconds
    try { $ownsMutex = $mutex.WaitOne() }
    catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
    $started = $clock.ElapsedMilliseconds
    $result = Export-DeckReadOnly
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
    $result.queueMs = $started - $queuedAt
    $result.powerPointMs = $clock.ElapsedMilliseconds - $started
} finally {
    if ($ownsMutex) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}

if ($result.slides.Count -ne 6) {
    Write-Warning "Expected six slides, found $($result.slides.Count). Exported all available slides."
}
$temp = Join-Path $Out ".bounds-$([guid]::NewGuid()).json"
try {
    ConvertTo-Json -InputObject $result -Depth 10 -Compress | Set-Content -LiteralPath $temp -Encoding UTF8
    & python -X utf8 (Join-Path $PSScriptRoot 'native.py') $FilePath $temp
    if ($LASTEXITCODE -ne 0) { throw "Native slide extraction failed (exit $LASTEXITCODE)." }
} finally {
    Remove-Item -LiteralPath $temp -ErrorAction SilentlyContinue
}
Write-Output "queueMs=$($result.queueMs) powerPointMs=$($result.powerPointMs) totalMs=$($clock.ElapsedMilliseconds)"
