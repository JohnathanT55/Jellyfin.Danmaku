[CmdletBinding()]
param(
    [ValidateSet('Release','Debug')][string]$Configuration = 'Release',
    [switch]$Legacy
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$project = Join-Path $repo 'src/Jellyfin.Plugin.Danmaku'
# On Windows an optional local SDK works without changing the system PATH.
$dotnet = 'dotnet'
$localSdk = Join-Path $repo '.local/dotnet/dotnet.exe'
if ($IsWindows -and (Test-Path -LiteralPath $localSdk -PathType Leaf)) {
    $dotnet = $localSdk
    $env:DOTNET_CLI_HOME = Join-Path $repo '.local/cli'
    $env:NUGET_PACKAGES = Join-Path $repo '.local/packages'
}
$csproj = Join-Path $project 'Jellyfin.Plugin.Danmaku.csproj'
[xml]$metadata = Get-Content -LiteralPath $csproj -Raw
$series = [string]$metadata.Project.PropertyGroup.ReleaseVersion
$version = if ($Legacy) { "$series.0" } else { "$series.1" }
$folder = if ($Configuration -eq 'Release') { '.artifacts' } else { '.artifacts/debug' }
$framework = 'net10.0'
$lockName = 'packages.lock.json'
$buildOptions = @('-p:Legacy=false')
if ($Legacy) {
    $folder += '/legacy'
    $framework = 'net9.0'
    $lockName = 'packages.legacy.lock.json'
    $buildOptions = @('-p:Legacy=true', '-p:MSBuildProjectExtensionsPath=obj/legacy/')
}
$lock = Get-Content -LiteralPath (Join-Path $project $lockName) -Raw | ConvertFrom-Json -AsHashtable
$controller = $lock.dependencies[$framework]['Jellyfin.Controller'].resolved
if ($controller -notmatch '^\d+\.\d+\.\d+$') { throw "Missing Jellyfin.Controller version in $lockName" }
$dest = Join-Path $repo "$folder/Danmaku_$version"
$zip = "$dest.zip"
New-Item -ItemType Directory -Path $dest -Force | Out-Null
& $dotnet restore $csproj --locked-mode --nologo @buildOptions
if ($LASTEXITCODE) { throw 'NuGet restore failed' }
& $dotnet build $csproj --no-restore -c $Configuration --nologo @buildOptions
if ($LASTEXITCODE) { throw 'Build failed' }
$dll = Join-Path $project "bin/$Configuration/$framework/Jellyfin.Plugin.Danmaku.dll"
$file = Join-Path $dest 'Jellyfin.Plugin.Danmaku.dll'
Copy-Item -LiteralPath $dll -Destination $file -Force
if ([Reflection.AssemblyName]::GetAssemblyName($file).Version.ToString() -ne $version) {
    throw "Compiled assembly version differs from $version"
}
$meta = [ordered]@{
    category='General'
    guid='6622d11b-15b9-4bef-aa3d-9f7bd500b62d'
    name='MakuFlow'
    description='在 Jellyfin 内置 Web 播放器显示弹幕。支持御坂网络、LogVar、B 站链接和本地 XML，按账号保存显示偏好。'
    overview='流幕 MakuFlow · Jellyfin 在线弹幕 · 自动匹配、手动选集与时间调整'
    owner='JohnathanT55'
    version=$version
    targetAbi="$controller.0"
    status='Active'
    autoUpdate=$true
    assemblies=@('Jellyfin.Plugin.Danmaku.dll')
}
$manifest=Join-Path $dest 'meta.json'
[IO.File]::WriteAllText($manifest,($meta | ConvertTo-Json).Replace([string][char]13,''),[Text.UTF8Encoding]::new($false))
# Package only our two release files. Stable entry order and times keep the digest reproducible.
$temp = "$zip.$([Guid]::NewGuid().ToString('N')).tmp"
try {
    $archive = [IO.Compression.ZipFile]::Open($temp, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($path in @($file,$manifest)) {
            $entry = $archive.CreateEntry([IO.Path]::GetFileName($path), [IO.Compression.CompressionLevel]::Optimal)
            $entry.LastWriteTime = [DateTimeOffset]::new(2000,1,1,0,0,0,[TimeSpan]::Zero)
            $bytes = [IO.File]::ReadAllBytes($path)
            $stream = $entry.Open()
            try { $stream.Write($bytes,0,$bytes.Length) }
            finally { $stream.Dispose() }
        }
    }
    finally { $archive.Dispose() }
    [IO.File]::Move($temp,$zip,$true)
}
finally { if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force } }
Write-Output $zip
Get-FileHash -Algorithm SHA256 -LiteralPath $zip | Select-Object -ExpandProperty Hash
