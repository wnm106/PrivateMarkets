# Opens each .pptx and .docx in the output folder in PowerPoint or Word itself and
# saves it as PDF, so the measurement compares against what Office really draws.
param([Parameter(Mandatory = $true)][string]$Dir)

$ErrorActionPreference = 'Stop'

$decks = Get-ChildItem -LiteralPath $Dir -Filter *.pptx
if ($decks) {
  $pp = New-Object -ComObject PowerPoint.Application
  try {
    foreach ($f in $decks) {
      # Open(FileName, ReadOnly = msoTrue, Untitled = msoFalse, WithWindow = msoFalse)
      $p = $pp.Presentations.Open($f.FullName, -1, 0, 0)
      $p.SaveAs("$($f.FullName).pdf", 32) # ppSaveAsPDF
      $p.Close()
      "PowerPoint: $($f.Name)"
    }
  } finally { $pp.Quit() }
}

$docs = Get-ChildItem -LiteralPath $Dir -Filter *.docx
if ($docs) {
  $w = New-Object -ComObject Word.Application
  $w.Visible = $false
  $w.DisplayAlerts = 0
  try {
    foreach ($f in $docs) {
      $d = $w.Documents.Open($f.FullName, $false, $true)
      $d.ExportAsFixedFormat("$($f.FullName).pdf", 17) # wdExportFormatPDF
      $d.Close(0)
      "Word: $($f.Name)"
    }
  } finally { $w.Quit() }
}
