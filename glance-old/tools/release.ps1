param([switch]$BuildOnly)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$csproj = Join-Path $root 'src\Glance\Glance.csproj'
$Version = ([xml](Get-Content $csproj -Raw)).Project.PropertyGroup.Version
if ([string]$Version -cne '1.1.20') { throw 'Expected the final legacy version 1.1.20.' }
$tag = "v$Version"
$repo = 'dpatrik0610/glance'
$rust = 'Glance-Rust-1.2.1-x64-setup.exe'
$installer = Join-Path $root "..\glance-rust\src-tauri\target\artifacts\release\$rust"
$hash = (Get-FileHash $installer -Algorithm SHA256).Hash

if (!$BuildOnly) {
    $commit = git.exe -C $root rev-parse HEAD
    if ($LASTEXITCODE) { throw 'Cannot read HEAD.' }
    $changes = git.exe -C $root status --porcelain -- . ':(exclude,glob)**/*.md'
    if ($LASTEXITCODE -or $changes) { throw 'Commit legacy changes first.' }
    $remote = git.exe -C $root ls-remote origin refs/heads/glance-rust
    if ($LASTEXITCODE -or ($remote -split '\s+')[0] -ne $commit) { throw 'Push glance-rust first.' }
    $release = gh.exe api "repos/$repo/releases/tags/rust-updates" | ConvertFrom-Json
    $asset = $release.assets | Where-Object name -eq $rust
    if ($LASTEXITCODE -or $asset.digest -ne "sha256:$hash" -or $release.assets.name -notcontains 'latest.json') {
        throw 'Publish the matching Rust installer and update feed first.'
    }
}
$iscc = @((Get-Command ISCC -ErrorAction Ignore).Source, "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe") | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $iscc) { throw 'Inno Setup 6 is not installed (it builds the setup): winget install JRSoftware.InnoSetup' }

Write-Host 'Building...' -ForegroundColor DarkGray
# Its own intermediate folder: bin\build is the deploy's, and a Glance running from there locks it.
# PublicBuild: the exe carries no path from this PC (and so no "Rebuild and restart").
$out = Join-Path $root "bin\release\Glance-$Version"
if (Test-Path -LiteralPath $out) { Remove-Item -LiteralPath $out -Recurse -Force }
dotnet publish $csproj -c Release -o $out "-p:OutDir=$root\bin\release-build\" -p:PublicBuild=true --nologo -v q -clp:ErrorsOnly
if ($LASTEXITCODE) { throw 'Build failed. Nothing was committed or published.' }
& "$PSScriptRoot\sign.ps1" -Path "$out\Glance.exe" | Out-Null

Write-Host 'Selftest...' -ForegroundColor DarkGray
$log = Join-Path $env:TEMP 'glance-selftest.txt'
$test = Start-Process "$out\Glance.exe" '--selftest' -WindowStyle Hidden -Wait -PassThru -RedirectStandardError $log
Get-Content $log -ErrorAction SilentlyContinue | Write-Host -ForegroundColor $(if ($test.ExitCode) { 'Red' } else { 'Green' })
if ($test.ExitCode) { throw 'Selftest failed. Nothing was committed or published.' }

$zip = Join-Path $root "bin\release\Glance-$Version-win-x64.zip"
Compress-Archive -Path "$out\*" -DestinationPath $zip -Force

# The installer. Its name must not end in -win-x64.zip: Services\Updater.cs picks the zip by that.
Write-Host 'Setup...' -ForegroundColor DarkGray
& $iscc /Q "/DAppVersion=$Version" "/DBuildDir=$out" "/O$root\bin\release" "$root\installer\Glance.iss"
if ($LASTEXITCODE) { throw 'Building the setup failed. Nothing was committed or published.' }
$setup = Join-Path $root "bin\release\Glance-$Version-setup.exe"
& "$PSScriptRoot\sign.ps1" -Path $setup | Out-Null

if ($BuildOnly) { return }
if ((Get-FileHash $installer -Algorithm SHA256).Hash -ne $hash) { throw 'Rust installer changed during packaging.' }
gh.exe release create $tag -R $repo --target $commit --latest --title "Glance $Version" --notes= $zip $setup
if ($LASTEXITCODE) { throw "Failed to publish $tag." }
