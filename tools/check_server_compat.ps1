[CmdletBinding()]
param([switch]$All)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$project = Join-Path $repo 'src/Jellyfin.Plugin.Danmaku'
$csproj = Join-Path $project 'Jellyfin.Plugin.Danmaku.csproj'
$dotnet = 'dotnet'
$localSdk = Join-Path $repo '.local/dotnet/dotnet.exe'
if ($IsWindows -and (Test-Path -LiteralPath $localSdk -PathType Leaf)) {
    $dotnet = $localSdk
    $env:DOTNET_CLI_HOME = Join-Path $repo '.local/cli'
    $env:NUGET_PACKAGES = Join-Path $repo '.local/packages'
}

# Check what the compiler actually referenced without loading or running any plugin.
function Test-JellyfinReferences([string]$Path, [string]$Version) {
    $stream = [IO.File]::OpenRead($Path)
    try {
        $pe = [System.Reflection.PortableExecutable.PEReader]::new($stream)
        try {
            $reader = [System.Reflection.Metadata.PEReaderExtensions]::GetMetadataReader($pe)
            $found = $false
            foreach ($handle in $reader.AssemblyReferences) {
                $reference = $reader.GetAssemblyReference($handle)
                $name = $reader.GetString($reference.Name)
                if ($name -notmatch '^(Jellyfin|MediaBrowser)\.') { continue }
                if ($reference.Version.ToString() -ne "$Version.0") {
                    throw "$name has version $($reference.Version), expected $Version.0"
                }
                if ($name -eq 'MediaBrowser.Controller') { $found = $true }
            }
            if (-not $found) { throw 'Missing MediaBrowser.Controller reference' }
        }
        finally { $pe.Dispose() }
    }
    finally { $stream.Dispose() }
}

# No Jellyfin.Controller 10.11.1 package was published to NuGet.
$versions = @('12.0.0','12.1.0','12.2.0','12.3.0','12.4.0','10.11.0')
if ($All) { $versions += 2..10 | ForEach-Object { "10.11.$_" } }
$versions += '10.11.11'

foreach ($version in $versions) {
    $legacy = $version.StartsWith('10.11.')
    $framework = if ($legacy) { 'net9.0' } else { 'net10.0' }
    # Each probe has separate intermediate files, lock file and output. Leave release inputs untouched.
    $intermediate = "obj/compat/$version"
    $props = @(
        "-p:Legacy=$legacy"
        "-p:JellyfinVersion=$version"
        "-p:MSBuildProjectExtensionsPath=$intermediate/"
        "-p:IntermediateOutputPath=$intermediate/build/"
        "-p:NuGetLockFilePath=$project/$intermediate/packages.lock.json"
        "-p:OutputPath=bin/compat/$version/"
    )
    & $dotnet build $csproj -c Release --nologo --verbosity quiet @props
    if ($LASTEXITCODE) { throw "Build failed for Jellyfin $version ($framework)" }
    $assembly = Join-Path $project "bin/compat/$version/Jellyfin.Plugin.Danmaku.dll"
    Test-JellyfinReferences -Path $assembly -Version $version
    Write-Output "PASS Jellyfin $version ($framework) compile and assembly references"
}
Write-Output "Verified $($versions.Count) Jellyfin.Controller versions."
