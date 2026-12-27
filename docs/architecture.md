# 架构与 API

## 设计边界

服务端参考 [官方模板](https://github.com/jellyfin/jellyfin-plugin-template) 和 [Fanart 插件](https://github.com/jellyfin/jellyfin-plugin-fanart)。`BasePlugin<PluginConfiguration>`、`IHasWebPages`、`IPluginServiceRegistrator` 提供插件入口、管理页面和服务注册。个性化数据和受保护配置通过独立控制器读写，通用插件配置对象为空。所有 Web 资源编译到 DLL 内，无需外部 CDN。

Web 展示层依赖 [12.4 的 pluginManager](https://raw.githubusercontent.com/jellyfin/jellyfin-web/v12.4/src/components/pluginManager.js) 所接受的页面工厂和播放器事件。上游 [关于修改 Web UI 的讨论](https://github.com/jellyfin/jellyfin-web/issues/6343) 说明其兼容性边界。这里没有给 Jellyfin Web 打永久文件补丁。依赖内部机制的部分集中在 `WebBridge.cs`、`Web/start.js`、`Web/bridge.js`，未来升级需用真实浏览器复验。

```text
Jellyfin Web
  ├── 播放事件 → 弹幕面板与渲染器
  └── 同源 /Danmaku/… → Jellyfin 会话与媒体权限
                                 ├── 账户偏好和分集映射
                                 ├── 御坂 / LogVar / 兼容 API
                                 ├── B 站公开 BV（手动直读）
                                 └── 当前媒体同名 XML（手动）
```

### 入口和降级

`IStartupFilter` 安装响应适配器。开启后只处理内置 Web 首页和 `web/config.json` 对应的普通 GET。先核对 Web 资源和冲突标记，在页面现有延迟脚本前增加 `../Danmaku/start.js`，并向配置插件列表注册一次 `JfDanmakuFactoryV1`。更新过的响应取消旧缓存标识，使用 `no-store`。检测到不兼容的结构、未知旧脚本、紧急停用标记时，适配器跳过处理。

入口只注册一个小型工厂，再异步加载同源的 `bridge.js`。渲染脚本缺失时工厂仍可完成注册。脚本若晚到，会查询当前播放状态并接入现有视频。脚本仅处理 Jellyfin 本地 HTML5 视频播放。按当前播放器和播放会话管理初始化与释放，取消旧请求，处理 SPA 页面、全屏及换集事件。叠层使用媒体时间、可见视频区域和有限轨道数排版。拖动时二分定位，暂停和页面不可见时停止动画，退出时销毁节点和事件监听。渲染使用纯文本，颜色值和显示长度受限。弹幕数表示可供渲染的记录数，密度、轨道、屏蔽词与显示区域会影响实际可见条数。

播放器每次 `requestAnimationFrame` 从 `video.currentTime` 取媒体时间，叠加当前播放流的 `transcodingOffsetTicks`，减去分集偏移与本次偏移。Jellyfin 播放管理器的离散时间快照不再用于逐帧位置。Canvas 测字宽，使用 CSS 位移，在屏最多 240 条。跳转时最多回看 1,200 条候选，字幕和视频元素保持独立。播放诊断的帧率统计的是弹幕回调，不代表屏幕刷新率或解码帧率。

### 服务与权限

- `Catalog` 从 Jellyfin 用户身份出发，拒绝无用户会话和纯 API Key。播放前检查服务是否启用、账号播放权限、用户可见视频和已选媒体库。服务器不再保存单独的弹幕账号名单。管理接口另外要求 Jellyfin 管理员权限。管理员查看资料也限当前选择的库。
- `Storage` 保持服务器设置、分集清单和偏好的独立快照。更新使用进程内互斥和原子替换。配置与批量绑定使用版本号，冲突时拒绝旧请求。令牌通过 Data Protection 按服务 GUID 保护，后台回读只返回是否存在令牌。
- `Upstream` 使用禁重定向、无 Cookie 的专用 HTTP 客户端。只拼接预定义端点，不开放用户自定义 URL 转发。同一分集的并发请求共用任务。按来源和配置版本缓存，变更后不再引用旧版本缓存。
- `Web/settings.js` 负责服务配置、绑定和清单预检。`Web/bridge.js` 获取服务器偏好、来源名称和已整理的弹幕。普通播放接口不返回上游的基础地址和客户端令牌。用户主动搜索会将当前片名、本季规则的关键词或自己输入的片名发送到选中服务，管理员的连接测试会触发探测。

## 路由

所有路径相对于 Jellyfin 的 `/Danmaku/`，JSON 使用 camelCase。只有 `start.js` 和 `bridge.js` 可匿名读取。`Me` 中的 `admin` 仅决定播放器是否展示管理入口，后台接口另行验证管理员权限。在线搜索、临时切源和 B 站直读共用 `canSearch`，本地 XML 使用 `canReadXml`。管理界面使用当前 Jellyfin Web 的请求头与同源地址。服务无需第二套登录系统。

| 方法与路径 | 作用 |
|---|---|
| `GET start.js`、`GET bridge.js` | 公开的版本化脚本，不含服务器配置 |
| `GET Me` | 用户权限、显示偏好、可临时搜索的服务名称及 ID |
| `PUT Me/Preferences`、`DELETE Me/Preferences` | 保存本人偏好或恢复服务器默认 |
| `GET Items/{id}/Sources` | 本集状态和可选来源索引 |
| `GET Items/{id}/Comments` | 通过 `index` 取已绑定来源。支持 `mediaSourceId` 检查、`local=true` 或 `ticket` 临时选集 |
| `GET Chinese/simplified`、`GET Chinese/traditional` | 有播放权限的用户可按需获取嵌入的 OpenCC 字符和词组字典，由浏览器本地转换 |
| `GET Items/{id}/Search?providerId=…` | 保留旧请求方式，当前作品名搜索，最多返回 250 个临时候选 |
| `POST Items/{id}/Search` | `providerId` 及 `keyword`。关键词为 null 时请求本集匹配，手输关键词只列候选。响应包含 `items`、`partial` 和本次忽略的御坂未入库分集数量 `notInLibrary`。按 `row` 分组，记录包括分集号、标题、轨道、临时凭据、是否可沿用到本季以及 `recommended` |
| `POST Items/{id}/Bilibili` | `providerId`、`video` 和可选 `direct`。规范化为 BV 或 ep，返回本次使用的短效凭据。直读限 BV，沿用全服在线搜索开关和视频播放权限 |
| `GET Admin`、`PUT Admin` | 获取管理配置、状态与库，按当前 revision 保存，不枚举账号 |
| `POST Admin/Providers/Test` | 由 Jellyfin 服务器按待保存的配置发起连接验证 |
| `GET Admin/Search` | 管理员按 `providerId`、`keyword` 查找可绑定的集 |
| `GET Admin/Items/{id}`、`PUT Admin/Items/{id}` | 查询视频指纹和绑定，提交一条共享更改 |
| `PUT Admin/Items/{id}/Season`、`DELETE Admin/Items/{id}/Season?revision=…` | 管理员使用配置版本设置或移除同系列同季的来源规则。保存前重新查询并验证选集 |
| `PUT Admin/Items/{id}/SeasonChoice` | 管理员用 `ticket` 沿用当前播放器候选。服务端校验账号、视频、季集、配置版本，再向上游核对。`?preview=true` 只预检 |
| `GET Admin/Items/{id}/AutoMatch` | 试算本集的自动匹配结果，若已有绑定则比较候选。不会改动映射 |
| `GET Admin/Bindings/Export` | 导出当前已核对的条目和来源 ID 对照表，列出跳过原因的计数 |
| `POST Admin/Bindings/Preview` | 核对 `revision` 和 `items`，只返回新增、已有、冲突 |
| `POST Admin/Bindings/Apply?configRevision=…` | 重新核对并在全部通过时写入新条目，不覆盖现有绑定 |

管理页先从 `Admin/Search` 取得候选。设置本季来源时，PUT 请求携带 `revision`、候选的 `name` 及其 `source` 下的 `providerId`、`keyword`、`episodeId`、`reference`、`title`。服务端重新查询后只允许与当前普通集相同且唯一的编号。按系列 ID 和季号持久化规则，搜索结果的临时行号不会保存。御坂同组内集号明确且已入库的 ID 存入本季规则。LogVar 通过原始引用与标题核对临时分集 ID，合并或带查询参数的引用仅保存 SHA-256 摘要。移除规则也需要配置版本。两种操作都返回新的 `revision`，不会更改 `bindingRevision`。

播放接口返回 `status`、`provider`、`offsetMs` 和 `lines`。在线来源还有 `stats`，区分空正文、时间无效、格式无效和不支持的模式。每条记录含以秒计的 `time`、整数 `mode`、十进制 RGB `color`、纯文本 `text` 和来源 `origin`（B 站 1、巴哈 2、弹弹 4、其他 8）。不返回原作者字段。支持滚动、反向与上下固定弹幕。标准分集 ID 只接受数字，手动搜索的候选与当前用户、视频、全局配置版本和 5 分钟有效期绑定。

### 限制与排错

| 项目 | 当前限制 |
|---|---|
| 显示与时间 | 播放面板临时调整 ±600 秒，后台单集偏移 ±3,600 秒 |
| 服务、来源 | 最多 12 个服务，每条绑定最多 12 个来源 |
| 搜索 | 用户搜索和链接共用每人 3 秒节流。分组结果最多 800 项，标为不完整时禁止自动推荐。候选内存上限 5,000 项，可能提前失效。LogVar 搜索限时 32 秒，其余 20 秒，仅完整非空结果缓存。御坂 2 小时，LogVar 60 秒，兼容服务 15 分钟，共计最多 16 MiB。手输查询、保存本季或自动匹配未命中会重新查询 |
| 弹幕响应 | 上游最多 64 MiB、260,000 条，单个搜索最多 5 MiB |
| B 站直读 | 点击后只请求 `api.bilibili.com` 的 BV 元数据与所选分 P 对应的公开 XML，分别限 2 和 12 MiB，禁用重定向、Cookie 和 XML 外部实体 |
| 近期缓存 | 内存目标上限 32 MiB，单个结果小于 12 MiB 且非空才缓存，过期 5 分钟。该数值不包含在途请求、解析和响应序列化所占内存 |
| 上游请求 | 弹幕拉取并发 3，连接超时 5 秒，弹幕任务预算 38 秒，御坂版本探测 12 秒，LogVar 搜索探测 32 秒，其余服务搜索探测 22 秒 |

常见返回为 401 未登录、403 服务停用、权限不足或候选已过期、404 无权播放或不在所选库、409 资料版本冲突或来源失效、429 搜索过快、502/504 上游异常或超时。`200` 也可能返回空列表，具体原因见 `status`。不要在故障反馈中粘贴真实令牌、私有地址、完整访问日志或播放清单。
