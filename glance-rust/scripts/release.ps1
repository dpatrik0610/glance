# Run with -WhatIf to check the existing build without building, pushing or publishing.
[CmdletBinding(SupportsShouldProcess)]
param()

$ErrorActionPreference = 'Stop'
$repo = 'dpatrik0610/glance'
$tag = 'rust-updates'
$url = "https://github.com/$repo"
$out = 'src-tauri/target/artifacts/release'

function Invoke-Checked($Program) {
    & $Program @args
    if ($LASTEXITCODE) { throw "$Program $($args[0]) failed ($LASTEXITCODE)." }
}

function Assert-ReleaseSource {
    if ((Invoke-Checked git.exe branch --show-current) -ne 'glance-rust' -or
        (Invoke-Checked git.exe rev-parse HEAD) -ne $commit) {
        throw 'Release from the same glance-rust commit throughout the build.'
    }
    $changes = Invoke-Checked git.exe status --porcelain -- . ':(exclude,glob)**/*.md' ':(exclude)scripts/release.ps1'
    if ($changes) { throw "Commit the Rust source changes first:`n$($changes -join "`n")" }
}

Push-Location (Split-Path $PSScriptRoot)
try {
    $commit = Invoke-Checked git.exe rev-parse HEAD
    Assert-ReleaseSource
    $config = Get-Content src-tauri/tauri.conf.json -Raw | ConvertFrom-Json
    $version = $config.version
    $base = "$url/releases/download/$tag"
    if ($version -notmatch '^\d+\.\d+\.\d+$' -or
        $config.plugins.updater.endpoints[0] -cne "$base/latest.json") {
        throw 'Check the Rust version and updater endpoint in tauri.conf.json.'
    }
    $name = "Glance-Rust-$version-x64-setup.exe"
    $installer = "$out/$name"
    $manifest = "$out/latest.json"
    $title = "Glance Rust $version"
    $notes = "Install $name on Windows x64. Built from $url/commit/$commit."

    $api = "repos/$repo"
    $permission = Invoke-Checked gh.exe api $api --jq '.permissions.push'
    if ($permission -ne 'true') { throw "GitHub write access required for $repo. Check gh auth status." }
    $releases = Invoke-Checked gh.exe api "$api/releases?per_page=100" --paginate --jq '.[] | [.tag_name,.id] | @tsv'
    $id = foreach ($line in $releases) {
        $ref, $number = $line -split "`t"
        if ($ref -ceq $tag) { $number }
    }
    if ($id) {
        $release = Invoke-Checked gh.exe api "$api/releases/$id" | ConvertFrom-Json
        if (!$release.prerelease -or $release.draft -or $release.immutable) {
            throw "Expected an editable, published prerelease at $tag."
        }
        if ($release.assets.name -contains 'latest.json') {
            $live = Invoke-Checked gh.exe release download $tag -R $repo --pattern latest.json --output - | ConvertFrom-Json
            if (!$live.version) { throw 'Cannot determine the published Rust version.' }
            if ([version]$live.version -ge [version]$version) {
                throw "Rust $($live.version) is already live. Choose a newer version."
            }
        }
    }

    if (!$WhatIfPreference) {
        Invoke-Checked bun.exe run build:release
        Assert-ReleaseSource
    }
    $feed = Get-Content $manifest -Raw | ConvertFrom-Json
    $windows = $feed.platforms.'windows-x86_64'
    $signature = (Get-Content "$installer.sig" -Raw).Trim()
    if ($feed.version -cne $version -or $windows.url -cne "$base/$name" -or
        !$signature -or $windows.signature -cne $signature -or !(Get-Item $installer).Length) {
        throw "Expected a matching installer, signature and manifest for $title."
    }
    $uploads = foreach ($file in $installer, "$installer.sig") {
        $asset = $release.assets | Where-Object name -eq (Split-Path $file -Leaf)
        if (!$asset) { $file }
        elseif ($asset.digest -ne "sha256:$((Get-FileHash $file -Algorithm SHA256).Hash)") {
            throw "A different $($asset.name) already exists. Refusing to overwrite it."
        }
    }
    if (!$PSCmdlet.ShouldProcess("$repo ($tag)", "Push glance-rust $commit and publish $title")) { return }

    Invoke-Checked git.exe push $url "${commit}:refs/heads/glance-rust"
    if (!$id) {
        Invoke-Checked gh.exe release create $tag -R $repo --target $commit --prerelease --latest=false --title $title --notes $notes $installer "$installer.sig"
    } else {
        foreach ($file in $uploads) {
            Invoke-Checked gh.exe release upload $tag -R $repo $file
        }
        Invoke-Checked gh.exe release edit $tag -R $repo --title $title --notes $notes
    }
    # Clients must never see a manifest pointing at an upload still in progress.
    Invoke-Checked gh.exe release upload $tag -R $repo $manifest --clobber
    Write-Host "Published $title at $url/releases/tag/$tag" -ForegroundColor Green
} finally {
    Pop-Location
}
