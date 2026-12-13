param([switch]$Revise)
$ErrorActionPreference="Stop"
$dir = (Resolve-Path "output/q13/museum").Path
$word=New-Object -ComObject Word.Application
$word.Visible=$false
$word.DisplayAlerts=0
function Get-WordProof($file,$name) {
    $doc=$word.Documents.Open($file,$false,$true,$false)
    try {
        $doc.Repaginate()
        $doc.ExportAsFixedFormat("$dir\$name.pdf",17)
        [PSCustomObject]@{
            file=$name
            version=$word.Version
            build=$word.Build
            pages=$doc.ComputeStatistics(2)
            tables=$doc.Tables.Count
            lines=$doc.Tables.Item(1).Rows.Count
            tested=$doc.Content.Text.Contains("榕桥老街修伞铺的二十秒")
            checkedAt=(Get-Date -Format o)
        } | ConvertTo-Json | Tee-Object -FilePath "$PSScriptRoot\$name-word.json"
    } finally {$doc.Close(0)}
}
try {
    Get-WordProof "$dir\E.docx" 'E'
    if ($Revise) {
      Copy-Item -LiteralPath "$dir\E.docx" -Destination "$dir\test.docx" -Force
      $doc=$word.Documents.Open("$dir\test.docx",$false,$false,$false)
      try {
        $find=$doc.Content.Find
        $ok=$find.Execute("榕桥修伞铺的二十秒",$false,$false,$false,$false,$false,$true,1,$false,"榕桥老街修伞铺的二十秒",2)
        if (!$ok) { throw "edit failed" }
        $doc.Save()
      } finally {$doc.Close(0)}
      Get-WordProof "$dir\test.docx" 'test'
    }
} finally { $word.Quit(0); [void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($word) }
pdftoppm -png -singlefile -r 135 "$dir\E.pdf" "$dir\E"
if ($Revise){pdftoppm -png -singlefile -r 105 "$dir\test.pdf" "$dir\test"}
