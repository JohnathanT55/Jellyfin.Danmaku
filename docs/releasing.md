# 维护与发布

用户安装见 [README](../README.md)。本页供维护者发布 GitHub Release。CI 在主分支提交与拉取请求时检查脚本、单元测试、构建和两份清单，只有读取仓库的权限。真实播放需按[验收步骤](acceptance.md)另行测试。

## 准备版本

在仓库根目录使用 PowerShell 7、.NET 10 SDK、Python 3.10+、Node.js 22 和已登录的 GitHub CLI。首个公开版本为 `v0.3.0.0`。后续发布递增 `Jellyfin.Plugin.Danmaku.csproj` 的四段版本，同时提交 `releases/<版本>.md`。保留插件名 `Danmaku` 和 GUID。若改变最低服务器版本，同时核对打包脚本、清单工具和测试的 `targetAbi`。

按版本说明完成实播验证，确认主分支 CI 通过，发布提交已推送，工作区干净。以下命令中的变量沿用到最后一步。

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repo = 'JohnathanT55/Jellyfin.Danmaku'
[xml]$project = Get-Content ./src/Jellyfin.Plugin.Danmaku/Jellyfin.Plugin.Danmaku.csproj -Raw
$v = $project.Project.PropertyGroup.Version
$tag = "v$v"
$notes = "releases/$v.md"
$out = '.artifacts/release'
$zip = "Danmaku_$v.zip"
python -B -m unittest discover -s tests -p 'test_*.py' -v
./tools/package.ps1
```

## 生成订阅清单

```powershell
$previous = @()
if ($v -ne '0.3.0.0') {
    gh release download --repo $repo --pattern manifest.json --output .artifacts/previous.json --clobber
    $previous = @('--previous', '.artifacts/previous.json')
}
python tools/manifest.py --zip ".artifacts/$zip" --repo $repo --notes $notes --output $out @previous
Get-Content "$out/manifest.json", "$out/manifest_cn.json"
if ((Get-FileHash "$out/$zip").Hash -ne (Get-Content "$out/$zip.sha256").Split(' ')[0]) {
    throw 'SHA-256 mismatch'
}
```

从第二版起请保留 `--previous`，输入上一稳定版的直连清单，下载失败时先修复原因。两个清单按版本降序保留历史。直连指向固定的版本标签，国内清单为各版本 ZIP 添加 `https://ghfast.top/` 前缀。Jellyfin 用完整 ZIP 的 MD5 校验安装，另附 SHA-256 供手动核对。需要复现清单时可指定 `--timestamp 2026-12-27T18:00:00Z` 并复用同一个 ZIP。

## 人工发布

```powershell
if (git status --porcelain) { throw 'Uncommitted files' }
$commit = git rev-parse HEAD
gh release create $tag --repo $repo --target $commit --title "Jellyfin 在线弹幕 $tag" `
    --notes-file $notes --latest "$out/$zip" "$out/$zip.sha256" "$out/manifest.json" "$out/manifest_cn.json"
```

仅上传上面四个文件。已发布的同版 ZIP 不应替换，变更请递增版本。海外直连入口为 [manifest.json](https://github.com/JohnathanT55/Jellyfin.Danmaku/releases/latest/download/manifest.json)，国内加速入口为 [manifest_cn.json](https://ghfast.top/https://github.com/JohnathanT55/Jellyfin.Danmaku/releases/latest/download/manifest_cn.json)。`latest` 始终指向最新稳定发布，请确保每次稳定发布都包含两份清单。

发布后逐个请求两个入口，确认首项版本正确，并下载各自 `sourceUrl` 对照 ZIP 校验值。在 Jellyfin 存储库中任选一路检查可见版本和安装，重启后检查插件状态、旧配置、媒体库权限和播放。第三方加速可能延迟或不可用，此时先核对 GitHub 直连。
