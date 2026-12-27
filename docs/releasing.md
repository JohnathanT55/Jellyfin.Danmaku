# 构建与发布

用户安装见 [README](../README.md)。发布需要 PowerShell 7、.NET 10 SDK、Python 3.10+、Node.js 22 和 GitHub CLI。主分支及 PR 的 CI 只读。线上验收和正式发布分别执行。

## 准备与验证

更新项目文件里的四段版本号，编写 `releases/<版本>.md`。保持原来的插件名、GUID 和两条订阅地址。在仓库根目录执行[兼容性测试](compatibility.md)，再构建两个包。

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repo = 'JohnathanT55/Jellyfin.Danmaku'
[xml]$project = Get-Content ./src/Jellyfin.Plugin.Danmaku/Jellyfin.Plugin.Danmaku.csproj -Raw
$v = $project.Project.PropertyGroup.Version
$out = ".artifacts/release-$v"
$notes = "releases/$v.md"
$zip = "Danmaku_$v.zip"
$legacy = "Danmaku_10.11_$v.zip"
./tools/package.ps1
./tools/package.ps1 -Legacy
```

## 生成存储库

两条清单各自保留历史。12.x 沿用 0.3.0.0 起的 `manifest.json`，10.11 从 0.4.0.0 起使用 `manifest-10.11.json`。清单内 MD5 用于 Jellyfin 安装校验，另附 SHA-256 供手动核对。命令从当前稳定版读取上一版清单。

```powershell
gh release download --repo $repo --pattern manifest.json --output .artifacts/previous.json --clobber
python -B tools/manifest.py --zip ".artifacts/$zip" --repo $repo --notes $notes --output $out --previous .artifacts/previous.json
$previous = @()
if ($v -ne '0.4.0.0') {
    gh release download --repo $repo --pattern manifest-10.11.json --output .artifacts/previous-10.11.json --clobber
    $previous = @('--previous', '.artifacts/previous-10.11.json')
}
python -B tools/manifest.py --legacy --zip ".artifacts/legacy/$zip" --repo $repo --notes $notes --output $out @previous
foreach ($file in $zip,$legacy) {
    if ((Get-FileHash "$out/$file").Hash -ne (Get-Content "$out/$file.sha256").Split(' ')[0]) { throw 'SHA-256 mismatch' }
}
```

## 公开发布

核对工作区、提交、CI 和验收结果，确认两份 ZIP 的目标 ABI 正确。发布后不要替换同版本 ZIP。每个稳定版均需提供两条清单，供 `releases/latest/download/` 访问。

```powershell
if (git status --porcelain) { throw 'Uncommitted files' }
$commit = git rev-parse HEAD
gh release create "v$v" --repo $repo --target $commit --title "Jellyfin 在线弹幕 $v" `
    --notes-file $notes --latest "$out/$zip" "$out/$zip.sha256" "$out/manifest.json" `
    "$out/$legacy" "$out/$legacy.sha256" "$out/manifest-10.11.json"
```

发布后用匿名请求检查两份清单的 ZIP 下载地址与摘要。按[实播验收](acceptance.md)检查对应版本的插件安装、设置保留、权限及播放。
