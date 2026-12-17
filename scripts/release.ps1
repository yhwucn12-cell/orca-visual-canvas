param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot)
$m=Get-Content orca-plugin.json -Raw -Encoding utf8|ConvertFrom-Json
if($m.version -notmatch '^\d+\.\d+\.\d+$' -or $m.publisher -ne 'yhwucn12-cell' -or $m.license -ne 'MIT'){throw 'Invalid manifest'}
if($env:GITHUB_REF_TYPE -eq 'tag' -and $env:GITHUB_REF_NAME -ne "v$($m.version)"){throw 'Version mismatch'}
if(git status --porcelain){throw 'Release requires a clean checkout'}
$files=git ls-files
if($LASTEXITCODE -or ($files -match '\.(ttf|woff|otf|zip|exe|dll|node|sqlite|env|log|tgz)$') -or ((git ls-files -s) -match '^120000')){throw 'Unexpected files'}
if(($files -match '\.woff2$').Count -ne 20){throw 'Font set changed'}
$stage=Join-Path ([IO.Path]::GetTempPath()) ('vc-'+[guid]::NewGuid())
$folder=Join-Path $stage 'visual-canvas'
New-Item -ItemType Directory $folder|Out-Null
try {
  git checkout-index --all --prefix="$($folder.Replace('\','/'))/"
  if($LASTEXITCODE){throw 'Checkout failed'}
  Copy-Item Install.cmd,README.zh-CN.md $stage
  if(Get-Command orca -ErrorAction SilentlyContinue){
    & (Join-Path $stage 'Install.cmd') --check
    if($LASTEXITCODE){throw 'Validation failed'}
  }
  New-Item -ItemType Directory -Force $OutputDirectory|Out-Null
  $zip=Join-Path $OutputDirectory "Visual-Canvas-$($m.version)-Windows.zip"
  [IO.Compression.ZipFile]::CreateFromDirectory($stage,$zip)
  $hash=(Get-FileHash $zip -Algorithm SHA256).Hash
  "$hash  $([IO.Path]::GetFileName($zip))"|Set-Content "$zip.sha256" -Encoding ascii
  Write-Output "$zip $hash"
} finally {
  if((Split-Path $stage -Parent) -eq [IO.Path]::GetTempPath().TrimEnd('\','/') -and (Split-Path $stage -Leaf) -match '^vc-[a-f0-9-]{36}$'){Remove-Item -LiteralPath $stage -Recurse -Force}
}
