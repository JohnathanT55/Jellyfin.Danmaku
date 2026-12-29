# 构建与发布

用户安装见 [README](../README.md)。发布需要 PowerShell 7、.NET 10 SDK、Python 3.10+、Node.js 22 和 GitHub CLI。主分支及 PR 的 CI 只读。线上验收和正式发布分别执行。

## 准备与验证

在项目文件中更新三段式 `ReleaseVersion`，编写 `releases/<版本>.md`。发布标签为 `v<版本>`。12.x 和 10.11.x 使用同一插件名与 GUID，插件版本末位分别为 `.1` 和 `.0`。在仓库根目录执行[兼容性测试](compatibility.md)，再构建两个包。

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repo = 'JohnathanT55/MakuFlow'
[xml]$project = Get-Content ./src/Jellyfin.Plugin.Danmaku/Jellyfin.Plugin.Danmaku.csproj -Raw
$v = $project.Project.PropertyGroup.ReleaseVersion
$out = ".artifacts/release-$v"
$notes = "releases/$v.md"
$zip = "Danmaku_$v.1.zip"
$legacy = "Danmaku_10.11_$v.0.zip"
./tools/package.ps1
./tools/package.ps1 -Legacy
```

## 生成统一存储库

只从上一稳定版读取 `manifest.json`。发布脚本会把 v0.4.1 及更早版本的下载链接迁移到新仓库。请保留 GitHub 对两个旧仓库名 `Jellyfin.Danmaku` 和 `LiuMuDanmaku` 的重定向，已有订阅仍在使用它。早期的两个 0.4.0.0 包版本号相同，统一清单保留原主清单的 12.x 记录，10.11 旧包仍可从原发布页下载。生成器同时写出内容相同的 `manifest-10.11.json` 供旧订阅使用。清单的 MD5 用于 Jellyfin 安装校验，另附 SHA-256 供手动核对。

```powershell
gh release download --repo $repo --pattern manifest.json --output .artifacts/previous.json --clobber
python tools/manifest.py --zip ".artifacts/$zip" --legacy-zip ".artifacts/legacy/Danmaku_$v.0.zip" `
    --repo $repo --notes $notes --previous .artifacts/previous.json --output $out
python tools/check_selection.py $out --version $v --repo $repo
```

## 发布

插件目录的封面来自清单顶层的 `imageUrl`。生成器会将 `docs/images/makuflow-rooftop.jpg` 复制到发布目录，与 ZIP 一同上传。更换封面时使用新的文件名，并同步更新生成器、测试和发布命令，避免客户端沿用已缓存的同名图片。

核对工作区、提交和 GitHub Actions 结果。发布后不要替换同版本 ZIP。两个清单文件都要上传，以便已有订阅继续通过 `releases/latest/download/` 更新。

```powershell
gh release create "v$v" --repo $repo --target (git rev-parse HEAD) --latest `
    --title "流幕 MakuFlow $v" --notes-file $notes `
    "$out/$zip" "$out/$zip.sha256" "$out/$legacy" "$out/$legacy.sha256" `
    "$out/makuflow-rooftop.jpg" "$out/manifest.json" "$out/manifest-10.11.json"
```

发布后用匿名请求核对两个订阅入口、ZIP 下载地址及摘要。按[实播验收](acceptance.md)检查插件安装、设置保留、权限及播放。
