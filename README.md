<div align="center">
  <img src="https://i.mji.rip/2025/09/27/eedc7b701c0fa5c1f7c175b22f441ad9.jpeg" alt="Clash" width="128" style="border-radius: 16px;" />
</div>

<h2 align="center">
LogVar 弹幕 API 服务器
</h2>

[![GitHub](https://img.shields.io/badge/-GitHub-181717?logo=github)](https://github.com/huangxd-/danmu_api)
![GitHub forks](https://img.shields.io/github/forks/huangxd-/danmu_api)
![GitHub Repo stars](https://img.shields.io/github/stars/huangxd-/danmu_api)
![GitHub License](https://img.shields.io/github/license/huangxd-/danmu_api)
![Docker Image Version](https://img.shields.io/docker/v/logvar/danmu-api?sort=semver)
![Docker Pulls](https://img.shields.io/docker/pulls/logvar/danmu-api)
[![telegram](https://img.shields.io/static/v1?label=telegram&message=telegram_channel&color=blue)](https://t.me/logvar_danmu_channel)
[![telegram](https://img.shields.io/static/v1?label=telegram&message=telegram_group&color=blue)](https://t.me/logvar_danmu_group)
[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/huangxd-/danmu_api)

---

一个人人都能部署的基于 js 的弹幕 API 服务器，支持爱优腾芒哔咪人韩巴狐乐西埋帆红弹幕直接获取，兼容弹弹play的搜索、详情查询和弹幕获取接口规范，并提供日志记录，支持vercel/netlify/edgeone/cloudflare/docker/hf/forward/rex/loon等部署方式，不用提前下载弹幕，没有nas或小鸡也能一键部署。

本项目仅为个人学习爱好开发，代码开源。如有任何侵权行为，请联系本人删除。

有问题提issue或 [私信机器人](https://t.me/ddjdd_bot) 都ok。

新加了 [tg频道](https://t.me/logvar_danmu_channel) ，方便发送更新通知，以及群组，太多人私信咨询了，索性增加一个 [互助群](https://t.me/logvar_danmu_group) ，大家有问题可以在群里求助。

> 请不要在国内媒体平台宣传本项目！

# 目录

- [目录](#目录)
  - [功能](#功能)
  - [前置条件](#前置条件)
  - [本地运行](#本地运行)
  - [Forward/Rex 真机调试](#forwardrex-真机调试)
  - [Loon 插件](#loon-插件)
  - [Bun 单文件构建（实验性）](#bun-单文件构建实验性)
  - [使用 Docker 运行](#使用-docker-运行)
  - [Docker 一键启动 【推荐】](#docker-一键启动-推荐)
    - [一键安装脚本](#一键安装脚本)
  - [安卓App](#安卓app)
  - [部署到 Vercel 【推荐】](#部署到-vercel-推荐)
    - [一键部署](#一键部署)
    - [优化点](#优化点)
  - [部署到 Netlify](#部署到-netlify)
    - [一键部署](#一键部署-1)
  - [部署到 腾讯云 EdgeOne Makers](#部署到-腾讯云-edgeone-makers)
    - [一键部署](#一键部署-2)
  - [部署到 Cloudflare](#部署到-cloudflare)
    - [一键部署](#一键部署-3)
    - [~~手动部署~~](#手动部署)
  - [部署到 Hugging Face Spaces](#部署到-hugging-face-spaces)
    - [Docker 部署](#docker-部署)
  - [API食用指南](#api食用指南)
    - [XML 格式说明](#xml-格式说明)
  - [环境变量列表](#环境变量列表)
    - [弹幕水印与溯源](#弹幕水印与溯源)
  - [采集源及对应平台列表](#采集源及对应平台列表)
  - [项目结构](#项目结构)
  - [注意事项](#注意事项)
    - [热更新相关](#热更新相关)
    - [其他注意事项](#其他注意事项)
    - [部署完成后在播放器填写后弹幕未生效自主排查步骤](#部署完成后在播放器填写后弹幕未生效自主排查步骤)
    - [关联项目](#关联项目)
    - [特别感谢](#特别感谢)
    - [贡献者](#贡献者)
    - [📈项目 Star 数增长趋势](#项目-star-数增长趋势)
      - [Star History](#star-history)

## 功能
- **API 接口**：
  - `GET /api/v2/search/anime?keyword=${queryTitle}`：根据关键字搜索动漫。
  - `POST /api/v2/match`：根据关键字匹配动漫，用于自动匹配。（已支持在match接口中通过@语法动态指定平台优先级，如`赴山海 S01E28 @qiyi`；已支持从网盘资源命名，如`无忧渡.S01E01.2160p.WEB-DL.H265.DDP.5.1`中提取 title/season/episode；`S00E01`与`S0E01`按特别篇匹配，只接受标题明确带`特别篇`、`番外`、`OVA`、`OAD`、`SP`或`Special`的候选；支持完整 Emby 路径与 `剧名_31`、`剧名.32`、`剧名-33` 等集号格式）；可通过 `AUTO_MATCH_MAPPING_TABLE` 配置跨标题、跨季和集数范围映射，也可通过 `AUTO_MATCH_MAPPING_TABLE_URL` 订阅远程规则；已支持外语标题匹配，如`Blood.River.S01E05`，需配置环境变量`TITLE_TO_CHINESE`使用；已适配该格式`爱情公寓.ipartment.2009.S03E05.H.265.25fps.mkv`标题；已支持AI自动匹配，需配合AI相关环境变量使用
  - `GET /api/v2/search/episodes`：根据关键词搜索所有匹配的剧集信息。
  - `GET /api/v2/bangumi/:animeId`：获取指定动漫的详细信息。
  - `GET /api/v2/comment/:commentId?format=json&duration=true`：获取指定弹幕评论；当 `duration=true` 且返回 JSON 时，会额外附带 `videoDuration` 字段，优先返回源站时长，拿不到时返回 `0`。
  - `GET /api/v2/comment?url=${videoUrl}&format=json`：通过视频URL直接获取弹幕（兼容第三方弹幕服务器格式）。
  - `POST /api/v2/segmentcomment?format=json`：通过comment接口返回体中的Segment类JSON数据获取单独一个分片的弹幕数据。
  - `GET|POST /api/v2/fongmi/danmaku?name={name}&episode={episode}`：FengMi影视api。
  - `GET|POST /danmaku`：兼容FengMi影视弹幕短地址（含 `/danmaku/api/v2/fongmi/danmaku` 兼容形式）；在FengMi自定义弹幕API中直接填写部署根地址（如 `http://192.168.1.7:9321`）也可使用，兼容地址末尾带 `/danmaku` 或 `/danmaku/` 的写法。
  - `GET /api/logs`：获取最近的日志（最多 500 行，格式为 `[时间戳] 级别: 消息`）。
  - `GET /api/cache/animes`：获取最近的 animes 缓存（系统管理接口，需 `ADMIN_TOKEN`）。
  - `POST /api/v2/favorite/add`：新增收藏。手动匹配测试使用 `{ "keyword": "火影忍者" }` 保存搜索关键词及整组搜索结果；同时兼容 `{ "fileName": "火影忍者 S01E01" }`。
  - `GET /api/v2/favorite/list`：获取收藏摘要列表，包含收藏关键词、来源、总集数、首条搜索结果图片、收藏时间及最近刷新时间；响应中的 `favoriteSupported` 表示当前部署是否具备持久化收藏能力。
  - `POST /api/v2/favorite/refresh`：使用 `{ "keyword": "火影忍者" }` 强制重新搜索并更新收藏缓存。
  - `POST /api/v2/favorite/schedule`：设置或关闭收藏的定时刷新（仅 Node/Docker 部署可用）。设置使用 `{ "keyword": "火影忍者", "schedule": { "frequency": "daily", "time": "03:00" } }`；每周模式需额外传 `"weekday": 1-7`（周一至周日），例如 `{ "frequency": "weekly", "time": "03:00", "weekday": 1 }`。关闭使用 `{ "keyword": "火影忍者", "schedule": null }`。固定按北京时间（`Asia/Shanghai`）执行，serverless 平台返回 `501`。
  - `POST /api/v2/favorite/remove`：使用 `{ "keyword": "火影忍者" }` 删除收藏及对应搜索缓存。
  - `POST /api/v2/local-danmu/upload`：上传并解析本地弹幕文件（`multipart/form-data`，字段包括 `file`、`title`、`year`、`type`，电视剧可指定 `season`、`episode`）。每次接收一个文件，最大 10 MB；管理页面的批量导入会依次调用此接口。
  - `GET /api/v2/local-danmu/list`：获取已上传的本地弹幕资源及按标题、年份、类型、季分组的列表。
  - `GET /api/v2/local-danmu/:resourceKey`：获取指定本地弹幕资源的元数据；`DELETE /api/v2/local-danmu/:resourceKey`：删除资源。
  - `PATCH /api/v2/local-danmu/:resourceKey`：编辑本地弹幕元数据；`scope=resource` 修改集数和显示文件名，`scope=group` 修改当前季的标题、年份、类型和季数。目标资源已存在时返回冲突错误，不会覆盖原文件。
  - 本地弹幕接口需要 `TOKEN` 或 `ADMIN_TOKEN`。默认仅管理员可上传和删除；设置 `LOCAL_DANMU_NOT_REQUIRE_ADMIN=true` 后，普通 `TOKEN` 也可执行上传和删除。Node/Docker 将资源保存到 `.cache/local-danmu`，云端部署使用 Redis 持久化。
- **弹幕格式输出**：支持 JSON、XML、ASS 及 [dan-any](https://github.com/ani-uni/dan-any) v3（`@ani-uni/dan-any` WASM / `@dan-uni/dan-any` 纯 JS 自动切换）支持的全部可导出格式，通过以下方式配置：
  - 环境变量：`DANMU_OUTPUT_FORMAT=json|xml|ass|...`（默认：json，支持 `ddplay.json`、`dplayer.json`、`artplayer.json`、`vod.json`、`animeko.json`、`generic.delimited`、`bili.xml`、`bili.pb`、`bili.pb.bstar`、`baha.json`、`iqiyi.xml`、`iqiyi.pb`、`tencent.json`、`tencent.pb`、`youku.json`、`mgtv.json`、`sohu.json`、`leshi.json`、`xigua.json`、`xigua.pb`、`migu.json`、`renren.json`、`hongguo.json`、`maiduidui.json`、`hanjutv.json`、`aiyifan.json`、`tucao.xml`、`lanerc.json`、`5dm.json`、`danuni.v3.bundle`、`danuni.v2.json`、`danuni.v2.binpb`；同时兼容旧别名 `danuni.json`、`danuni.binpb`）
  - 查询参数：`?format=xml` 或 `?format=json` ...（优先级最高）
  - 优先级：查询参数 > 环境变量 > 默认值
  - 示例：`GET /api/v2/comment/10001?format=xml` 返回 XML 格式弹幕
  - **XML 格式说明**：完全遵循 Bilibili 标准格式，8字段标准弹幕属性
  - **管理面板详细统计**：Node / Docker / Hugging Face 的 Node 服务可选使用浏览器 dan-any 统计资源（构建失败仅告警，不影响 API 启动）。Vercel、Netlify、EdgeOne、Cloudflare 和 Loon/Surge/Forward 等插件暂不提供详细统计，普通统计和热力图仍可使用。
  - **ASS 格式说明**：`?format=ass` 返回 `text/x-ssa; charset=utf-8` 字幕文本，使用 dan-any v3 内置 `generic-ass` 导出器，支持滚动、顶部和底部弹幕；画布可选 720p、1080p 或 4K，默认 1080p，字号、描边、行距和边距按 1080p 基准自动等比缩放，内置字宽估算与轨道碰撞避让，轨道满时跳过溢出弹幕，不嵌入 RAW 注释。样式仅通过 `ASS_*` 环境变量配置，非法值回退默认值；不支持样式查询参数。缓存只保存弹幕，配置变化后会重新渲染。分片地址列表及转换失败时保持 JSON；管理页可导出 `.ass`，Forward widget 不支持 ASS，保持 JSON。
- **日志记录**：捕获 `console.log`（info 级别）和 `console.error`（error 级别），JSON 内容格式化输出。
- **永久收藏缓存**：适合《火影忍者》《名侦探柯南》等集数较多、重复搜索耗时较长的剧集。只缓存剧集搜索结果，不缓存弹幕。
  - `GET /api/v2/favorite/list` 是公开只读接口，无需 token。其他收藏接口在自定义 `TOKEN` 时，必须使用 `/{TOKEN}/api/v2/favorite/...` 或 `/{ADMIN_TOKEN}/api/v2/favorite/...` 形式显式携带 token；使用默认 `TOKEN=87654321` 且未开启管理员限制时可省略 token。配置 `FAVORITE_REQUIRE_ADMIN=true` 后，写入和管理操作仅允许 `ADMIN_TOKEN`。
  - 在 UI 的“接口调试 → 弹幕测试 → 手动匹配测试”中输入关键词并搜索，搜索成功后点击“收藏”按钮即可保存整组搜索结果；已收藏时可再次点击按钮取消收藏。
  - 收藏名称和缓存键使用手动搜索框中的原始关键词，例如搜索“火影忍者”即收藏为“火影忍者”；列表图片取第一条搜索结果的图片。
  - 后续搜索或自动匹配命中收藏时直接从永久缓存返回，不再请求外部弹幕源；除精确关键词外，也会使用收藏剧名包含关系匹配同名剧场版、季度等变体。
  - “收藏”标签页支持搜索收藏、强制刷新和删除，每项会显示收藏时间及最近刷新时间。刷新会绕过已有缓存重新查询；删除会同时移除对应搜索缓存。
  - 收藏不受 `SEARCH_CACHE_MINUTES`、普通搜索缓存 500 条上限或过期清理影响。
  - 支持定时刷新收藏：在“收藏”标签页点击“定时刷新”按钮，选择每天或每周（1-7 对应周一至周日）与执行时间，固定按北京时间（`Asia/Shanghai`）运行；已配置的条目按钮会显示类似“每天 03:00”“周一 03:00”，条目下方显示下次执行时间和最近状态。
  - 定时刷新失败会保留旧缓存并在 10 分钟后自动重试一次，仍失败则等待下一个正常周期，不再继续重试；服务停机错过执行时间时，重启后只补执行一次并重新计算下一周期。
  - 定时刷新计划随收藏一起保存在 `.cache/favoritesCache` 或 Redis 中，Node/Docker 重启后如需保留请挂载 `.cache` 目录或配置 Upstash Redis；纯内存收藏及计划会随进程重启丢失。Vercel、Cloudflare、Netlify、EdgeOne、Hugging Face 等 serverless 平台不启动调度器，按钮会禁用并提示“仅支持 Node/Docker 部署”。
  - Node/Docker 部署会写入 `.cache/favoritesCache` 永久保存，请挂载 `.cache` 目录；serverless 平台必须配置 Redis 才启用收藏按钮，否则界面会置灰并提示配置 `UPSTASH_REDIS_REST_URL`、`UPSTASH_REDIS_REST_TOKEN`。配置 Redis 后可跨冷启动和实例恢复。
- **智能缓存管理**：支持内存缓存搜索结果和弹幕数据，避免短期内重复的不必要API请求。包括：
  - 搜索结果缓存（可通过 `SEARCH_CACHE_MINUTES` 配置，默认3分钟）
  - 弹幕缓存（可通过 `COMMENT_CACHE_MINUTES` 配置，默认3分钟）
  - 永久收藏缓存（无 TTL、无数量上限，Node/Docker 可持久化到 `.cache/favoritesCache`）
  - 用户偏好记录（可通过 `MAX_LAST_SELECT_MAP` 配置，默认100条）
  - Redis 分布式缓存支持，包括本地redis和upstash redis（可选）
  - 配置 Redis 可持久化原有查询信息和永久收藏；弹幕缓存可通过 `COMMENT_CACHE_PERSIST` 写入 Redis 或本地二级缓存，搜索结果仍只保存在实例内存中
  - 本地和Docker部署支持实时保存缓存到文件（挂载.cache目录即可）
- **部署支持**：支持本地运行、Docker 容器化、Vercel 一键部署、Netlify 一键部署、EdgeOne Makers 一键部署、Cloudflare 一键部署、Hugging Face Spaces部署、Docker 一键启动、Forward/Rex 插件一键安装和 Loon 插件一键安装。
- **续季首播年份兼容**：`POST /api/v2/match` 默认兼容 Plex / Sonarr 等文件名沿用整部剧首播年份的情况，例如 `Classroom of the Elite (2017) - S03E01` 对应第三季 `(2024)`。仅在原匹配流程全部失败后尝试，要求剧名或别名一致、季号一致、目标集有明确集号，且候选年份晚于文件名年份。支持 `S03`、`Season 3`、`3rd Season`、`第三季`、Unicode 罗马数字等季号；主标题与别名的明确季号有冲突时拒绝补偿，普通别名中的数字不作为季号。分集本身标明其他季或多个冲突季号时也会排除，不把重复平台链接或综艺上中下期当作新集。类型或标题中的电影、剧场版、特别篇、外传等标记不能借基础别名绕过；请求本身是“电影少女”等完整剧名且候选一致时不按标题关键词误排除。英文名需要源提供对应别名或使用现有中文翻译功能。不增加搜索或 AI 调用，也不会替换已有命中结果。
  - 多个不同年份的合格候选仍返回未匹配，确认歧义后立即停止扫描；接口详情中的候选数是停止前确认的数量，不代表全部结果。同一年份的多个源按现有平台和手动优选规则选择。补偿仅对目标季集生效，不扩展跨季顺延，不作用于第一季、显式季集映射目标或当前季有手动集数偏移的请求。歧义场景可通过 `AUTO_MATCH_MAPPING_TABLE` 指定目标剧名、年份和季集；年份不是作品唯一标识，单个新版候选或同年同名的不同版本仍不能完全排除误匹配。
- **媒体库剧集文件名**：`POST /api/v2/match` 在中文翻译和源搜索之前，清理 `Title (2019) - S01E01`、`Title（2019） S01E01`、`Title - S01E01` 的末尾年份和独立分隔符。年份仍作为匹配条件保留；`The Office (US)`、`Dr. Stone`、`Spider-Man`、`86` 等剧名内容不删除，多年份歧义不猜测，电影和原点号命名不改。翻译关闭或失败时同样用干净标题搜索；`TITLE_NOISE_FILTER` 仍在翻译后执行。
  - 优先保留处理后标题的历史上下文：翻译成功时先查译名；未翻译时，季集映射、手动选择和缓存先查旧标题经过杂音过滤、繁转简后的键，随后才兼容旧原始名与新干净名。剧名映射仍按翻译后、过滤前标题查表；目标只读取自己的偏好，不继承原剧默认选择。旧显式同季选择仍可覆盖映射，原始名默认选择不能挡住处理后标题的显式选择。请求 `@平台` 和按播放器原名查平台规则的行为不变。
  - 兼容键只查本地配置与缓存，不重新发送脏标题给 TMDB 或源站；复用旧同季及不带季号的精确收藏/普通缓存，普通缓存缺集时保留同一旧标题下连续后续季的拼接，收藏缺集仍不联网。不同旧标题的缓存不混合，其他季收藏不作为同季兼容兜底。季集映射仅按实际命中输入键保留收藏标记，不把原剧收藏当作目标候选。
  - 带年份且季集大于零的普通匹配按“查询标题、年份、季”保留隔离内存缓存，括号与点号命名共用此机制；电影、显式季集映射目标不启用。普通缓存须在年份允许的候选中确认目标集，不能让另一版本的集数掩盖缺集；当前季有手动偏移时使用偏移后的实际目标。AI 已启用且旧缓存按原规则可用时仍交给原 AI 流程，不在缓存层新增年份否决；这保留历史行为，并不保证 AI 选中的作品年份正确。缓存不足时重新搜索，旧详情不覆盖新搜索详情。隔离条目共用既有 TTL、500 条上限及清空机制，不持久化、不迁移旧数据；缓存接近上限时可能更早淘汰旧条目。
  - 按文件名收藏与自动匹配共用旧剧名映射兼容顺序。无显式剧名映射、且带年份和正常季集的文件名收藏使用 `剧名 (年份)` 区分版本，并优先复用已有旧完整名或可确认同年的收藏键，不重复创建或重置刷新计划；显式映射目标仍使用目标名，手动 `keyword` 新增仍保持整剧语义。文件名收藏附带可选 `fileIdentity`（查询剧名、文件年份，以及分季收藏的季号），随原收藏存储保存，恢复和刷新时保留。旧 `_S季号` 键的季约束始终有效，当前季精确收藏先于整剧收藏，不能按插入顺序跨季命中；整剧收藏不因按某季文件名重存而缩为单季。旧数据无须迁移，仅再次按文件名收藏并确认身份时补充字段。
  - 删除年份收藏会清理对应隔离快照及共享普通缓存，保留其他年份的隔离快照和收藏；删除旧标题收藏同样通过关联信息清理干净标题普通缓存。成功强制刷新使相关旧隔离快照失效，空结果刷新不清空旧隔离快照。缓存关联按元数据中的完整标题与旧标题键处理，不按相似前缀删除其他剧。无年份普通搜索以及未补充身份的旧收藏保留既有行为，不承诺所有历史收藏都能自动消歧。
  - 已绑定文件身份的收藏刷新先校验后写入：必须确认原剧名、已收藏季度和每季原版本年份，允许同版本换源及新增分集；续季首播年份兼容沿用明确季号、标题/别名及分集校验。其他年份、错季、无年份或多版本歧义不能覆盖旧快照，整剧刷新缺失已收藏季度也会保留旧快照并返回失败；不自动扩展到未收藏的新季。校验失败不改写搜索缓存；刷新期间收藏被删除或替换则返回冲突。未绑定身份的旧手动收藏刷新保持原行为。
- **手动选择记忆**：支持记住之前搜索title时手动选择的anime，并在后续的match自动匹配时优选该anime，支持记住集episode，下次自动匹配时会对集进行偏移【实验性】。
- **手动搜索支持输入播放链接获取弹幕**：支持手动搜索的播放器输入爱优腾芒哔咪狐乐西埋巴Ani红播放链接可获取弹幕，如`senplayer`。
  - 支持空格分隔多个链接合并弹幕，例如：`https://www.iqiyi.com/v_xxx.html https://v.qq.com/x/cover/xxx.html`
  - 支持链接尾部追加时间偏移，例如：`https://www.iqiyi.com/v_xxx.html@-50`（提前50秒）、`https://v.qq.com/x/cover/xxx.html@%11`（百分比缩放）
- **弹幕转换功能**：支持通过环境变量配置弹幕转换规则，包括：
  - 将顶部和底部弹幕转换为浮动弹幕（`CONVERT_TOP_BOTTOM_TO_SCROLL`）
  - 转换弹幕颜色为白色或彩色（`CONVERT_COLOR`），支持自定义颜色池（`COLOR_POOL`）
  - 解决部分播放器不支持顶部/底部弹幕和彩色弹幕的问题
  - 增加点赞数显示，先去重再拼接点赞标记，点赞数缩写显示，≥5 才显示，避免低赞干扰
- **弹幕限制数量**：支持通过环境变量配置等间隔采样弹幕数量。
- **弹幕时间偏移功能**：支持通过环境变量 `DANMU_OFFSET` 配置弹幕时间偏移，解决弹幕与视频不同步的问题。格式为 `剧名:秒`（全剧偏移）、`剧名/季:秒`（整季偏移）、`剧名/季/集:秒`（单集偏移），支持指定来源 `剧名@来源:秒`、`剧名/季@来源1&来源2:秒`（不指定来源则对所有来源生效），多条用逗号分隔。例如：`overlord/S01:90, re-zero/S02@bilibili:120, re-zero/S02/E03@dandan&bilibili:10`。正数表示弹幕延后（向右），负数表示弹幕提前（向左）。另外支持百分比模式：在来源或路径末尾增加 `%`，如 `东方/S03/E02@tencent%:11`，表示按公式 `原时间 * (视频时长 + 偏移秒数) / 视频时长` 缩放全部弹幕时间，更适合整集整体快慢不一致的场景。另外在手动解析链接时，可以在链接末尾追加 `@秒数` 或 `@%秒数` 实现单链接时间偏移。
- **弹幕分片请求**：
  - `/api/v2/comment` 请求时支持定义 `segmentflag=true` 参数，用于请求弹幕分片列表
  - `/api/v2/comment/:commentId?format=json&duration=true` 可在 JSON 返回体中附带 `videoDuration`
  - `/api/v2/segmentcomment` 通过comment接口返回体中的Segment类JSON数据获取单独一个分片的弹幕数据
- **UI界面-后台配置管理系统**：支持通过UI执行一些操作（详细见 [UI 系统使用说明](https://github.com/huangxd-/danmu_api/tree/main/danmu_api/ui/README.md) ），包括：
  - 配置预览
  - 日志查看
  - 接口调试/弹幕测试
    - 自动匹配测试、手动匹配测试及收藏管理
  - 推送弹幕
  - 请求记录（含接口详情：处理流水线步骤、结果诊断、配置生效与脱敏视图）
  - 本地弹幕上传、列表管理和删除
  - 系统管理

## 前置条件
- Node.js 26 LTS（见 `.nvmrc`）；使用 nvm 时运行 `nvm install && nvm use`。
- pnpm（版本见 `package.json` 的 `packageManager`）。Node.js 不附带 Corepack 时可运行 `npm install -g pnpm@10.34.11`。
- Docker（可选，用于容器化部署）

## 本地运行
1. **克隆仓库**：
   ```bash
   git clone <仓库地址>
   cd <项目目录>
   ```

2. **安装依赖**：
   ```bash
   pnpm install --frozen-lockfile
   ```

3. **配置应用**（可选）：

   本项目支持两种配置方式，优先级从高到低：
   1. **系统环境变量**（最高优先级）
   2. **.env 文件**（低优先级）- 复制 `config/.env.example` 为 `config/.env` 并修改

4. **启动服务器**：
   ```bash
   pnpm start
   ```
   服务器将在 `http://{ip}:9321` 运行，默认token是`87654321`。Node 服务默认通过 `::` 同时监听 IPv6 和 IPv4；不支持 IPv6 绑定时会自动回退到 `0.0.0.0`。IPv6 地址访问格式为 `http://[IPv6地址]:9321`。若操作系统强制启用了 `IPV6_V6ONLY`，需调整系统网络策略后才能通过同一监听端口接受 IPv4 连接。
   如需修改端口，可设置环境变量 `DANMU_API_PORT`（例如 `DANMU_API_PORT=8080 pnpm start`）；设为 `0` 时，主服务和回环代理都使用系统分配的端口。

   旧版 Node.js 从 18.19 起保留服务运行兼容。独立的 Runtime compatibility CI 在 Node 18.19.0 上启用严格引擎校验，并运行 `pnpm test:node-min`，覆盖旧版 HTTP 传输、Web 资源构建与服务，以及本地弹幕导出的烟雾测试；全量测试和开发默认仍使用 Node 26。

   请不要使用 `--no-optional` 安装：原生 Fetch 不可用或 Node 低于 20.19 时使用 `node-fetch`。现代 Node 优先使用 Undici 处理 DNS 固定连接和环境变量代理；打包环境未提供 Undici 时，回退到 `node-fetch`，仍保留固定连接或代理设置。标准 Docker 镜像使用 Node 26，保留 Undici，不打包 `node-fetch`。
   HTTPS 反向代理应传递 `X-Forwarded-Proto`；无法传递时可设置 `DANMU_API_PUBLIC_PROTO=https`，用于生成正确的对外弹幕链接。

   **热更新支持**：修改 `config/.env`，应用会自动检测并重新加载配置（无需重启应用）。

   或者使用下面的命令
   ```bash
   # 启动
   node ./danmu_api/server.js
   # 开发：监听文件变更并重启服务
   pnpm dev
   # 全量测试（与 CI 一致）
   pnpm test
   # 只跑 API / 插件测试
   pnpm test:api
   pnpm test:plugins
   # 只跑单个测试文件
   node --test danmu_api/tests/utils/merge-util.test.js
   # 构建forward弹幕插件
   node build-forward-widget.js
   # 测试forward弹幕插件（真实联网，需手动执行）
   node forward/forward-widget.spec.js
   # 测试 Rex JavaScriptCore 沙箱全链路（macOS + Xcode/Swift，独立 opt-in）
   pnpm test:rex-jsc
   # 真实联网检查全部源（macOS + Xcode/Swift）
   pnpm test:rex-jsc:live
   # 仅检查指定源；列出全部范围/配置要求用 --list
   pnpm test:rex-jsc:live --sources bilibili,hongguo
   # 默认最多 4 个源并行；设为 1 恢复串行，支持任意正安全整数
   pnpm test:rex-jsc:live --concurrency 4
   # 显式读取配置并保存脱敏报告（不会自动读取 config/.env）
   pnpm test:rex-jsc:live --env-file config/.env --report /tmp/rex-jsc-live.json
   ```

   > 默认离线测试用例位于 `danmu_api/tests/`，目录与 `danmu_api/` 源码目录一一对应（`utils/`、`sources/`、`apis/`、`configs/`、`models/`、`ui/`），
   > 跨模块的请求级用例放在 `tests/` 顶层，共享夹具在 `tests/helpers/`。
   > `pnpm test` 使用 `node --test --test-concurrency=1`：本地弹幕与 Bangumi Data 用例会读写仓库根目录的 `.cache/`，
   > 因此测试文件必须串行执行，请勿去掉 `--test-concurrency=1`。
   > 全量测试使用 Node 的默认发现规则。`pnpm test:api` 只运行 API 用例并先构建 Web 资源，`pnpm test:plugins` 则只运行 Forward/Loon 用例。已安装 Vite+ 的开发环境也可以用 `vp run test:api` 或 `vp run test:plugins` 调用同一组任务。
   > `danmu_api/tests/manual/live-source-checks.js` 是依赖真实数据源的手工巡检用例，不会被自动发现、也不参与 `pnpm test`；
   > 手动执行：`node --test danmu_api/tests/manual/live-source-checks.js`（详见文件头说明）；
   > 其中写入真实平台环境变量 / 触发真实部署 / 写真实 Redis 的用例默认跳过，需要时加 `LIVE_SOURCE_WRITE_CHECKS=true`。
   > `pnpm test:rex-jsc` 使用 macOS 系统 JavaScriptCore 执行构建后的 Forward bundle，模拟 `Widget` 宿主并提供离线 HTTP 桩；不访问真实网络，不替代 Rex iOS App 真机冒烟。非 macOS 会跳过。
   > Rex JSC 脚本统一位于 `forward/rex-jsc-*`。运行前构建一次 bundle，并用 `swiftc` 将 harness 编译为临时可执行文件（编译失败直接终止）。`pnpm test:rex-jsc:live` 默认最多 4 个源并行，可通过 `--concurrency <正安全整数>` 调整，`1` 为串行。各源仍使用独立进程、JSC 上下文和临时内存存储；传入沙箱的同一非空 `PROXY_URL` 按配置值精确匹配并互斥执行，不同代理和直连源可以并行，不拆解代理规则。覆盖范围见下表：所有启用的弹幕源均执行 `full-chain`，不再用固定链接/ID 绕过搜索与详情；搜索型采集源仍只验证搜索，不能算作弹幕全链路通过。
   > 每个源输出 `RUN / PASS / FAIL / SKIP` 及耗时，运行日志按启动/完成顺序输出，最终 JSON 报告保持源选择顺序并记录并发配置；失败或超时后继续其他源，任一实际执行项失败则命令非零退出。`vod`、`other` 按测试策略固定跳过，即使已配置地址或通过 `--sources` 显式选中也不请求；此外缺少必要配置和 Forward 不支持的本地源会跳过。跳过项不启动进程、不占并发额度。其余源的网络故障、空弹幕和脚本异常不会自动跳过。单源从启动起计时，上限 180 秒，超时终止该子进程并释放其代理锁；宿主单请求最多 30 秒，不额外重试整个场景。
   > 同一源内仍按集、按分段顺序检查：先探测前 3 段，仅当前 3 段均正常但为空时补查第 4–6 段，任一段含有效正文和时间戳即停止；API 返回错误或格式错误立即失败，不通过补查掩盖。西瓜仍最多 2 段；Animeko 最多检查前 3 集，每集应用相同规则，其他弹幕源检查搜索命中作品的首集。搜索、详情或分段阶段失败时，不退回固定视频链接。报告用 `samplingPhase` 区分 `probe` 与 `fallback`，并记录补查次数。3+3 保留原先“非空即停”的请求上限，不保证比原策略减少请求，主要提速来自源间并行。不会穷举整剧，不固定弹幕条数。真实联网用例不进入 `pnpm test` 或 CI；矩阵、分段及并发调度的离线回归会随 `pnpm test` 执行。
   > 默认不读取本地 `.env`；可传 `--env-file`，系统环境变量优先。仅将各源所需的 TMDB Key、Cookie、弹弹play账号密码、VOD/自定义/第三方地址及适用的代理配置传入沙箱，不读取 Redis/部署/AI 凭据。`dandan` 必须同时配置非空的 `DANDANPLAY_ACCOUNT` 和 `DANDANPLAY_PASSWORD`，否则显示 `SKIP` 且不发送源请求；显式指定 `--sources dandan` 也遵循此规则。账号密码仅注入 dandan 的独立测试沙箱，并参与日志与报告脱敏。可用 `REX_JSC_TITLE_<源名大写>` 调整搜索样本，例如 `REX_JSC_TITLE_CUSTOM=庆余年`。报告记录阶段、状态码、字节数、部分日志和分段计数，不记录 HTTP 认证头/请求体或完整查询参数；配置地址路径与日志中的 URL 会脱敏。
   > 正式 Forward 插件不会读取服务器的 `config/.env`：请在插件全局配置中填写 `dandanplayAccount`（弹弹play账号）和 `dandanplayPassword`（密码），两项同时填写后通过 NipaPlay 中转服务获取弹幕；缺任一项时插件保留匿名镜像回退，只有 Rex live 强制跳过。CLI 将上述环境变量映射到这两个正式插件参数，四个入口使用相同配置链，不再临时覆盖 `Globals.init()`。有效密码原样传递；账号密码和令牌不会额外写入插件业务缓存，插件配置由宿主管理。
   > Forward 不包含本地 Bangumi Data 数据集、下载器或文件缓存；构建时将其查询替换为空结果，保留上游已返回的剧集及现有 metadata 补集逻辑。服务端仍使用真实 Bangumi Data 实现。

   > 红果选集一致性只检查本地链接及源生成的集标题，不为校验刷新上游分集列表。分段缓存可保存已确认的 `hongguoEpisodeBinding`（剧集、视频 ID、集号），缓存命中和刷新沿用该身份，不受随后上游集号变化影响；本地明确错集仍拒绝，旧缓存缺少依据时仅告警并沿用已有 vid，不清空历史缓存。分段原有过期、范围及空弹幕刷新策略保持不变；未解析视频 ID 仍报错。红果五分钟分集缓存仅保存非空且全部解析完成的列表，空结果或部分解析失败不会阻止下一次请求恢复。

   > Forward 构建使用专用 Widget HTTP 适配器，共享 URL、查询参数和响应工具，不再带入服务端 HTTP 实现及 `pako`。GET/POST 原样透传宿主选项（包括编码、Base64/zlib 和重定向）；B 站搜索前缀检查在 Widget 完整下载后执行，不依赖 Node 流。所有现有源、OpenCC 简繁转换词典和爱奇艺 Brotli 解压均保留。
   > 默认 `pnpm build-forward-widget` 输出 UTF-8 压缩发布版，保留全局入口、元数据和业务日志，但会压缩代码并移除 `console` / `debugger`，不保留函数名和类名；`pnpm build-forward-widget:debug` 输出可读且带脱敏回传的 debug 版。两版使用相同依赖裁剪，安装时仍只需对应的单个 `.js` 文件。构建打印最终字节数，并生成旁置 `.js.meta.json`（依赖图及 `finalBytes`，无需安装）；发布版超过 5,000,000 字节（5 MB）或包含外部模块导入时构建失败；当前发布版约 100 万字节，后续以实际构建输出为准。

   > 运行结束后，`SUMMARY` 计数下方会分别列出成功源（PASS）、失败源（FAIL）和跳过源（SKIP），各组保持源选择顺序；空组显示“无”，无需回翻并行日志查找结果。

   | 验证范围 | 源 |
   | --- | --- |
   | `full-chain`：Forward 搜索 → 详情 → 分段列表 → 弹幕 | `bilibili`（圣斗士星矢 THE LOST CANVAS 冥王神话，26 集全免）、`hongguo`（持械入宋）、`renren`（瑞克和莫蒂）、`dandan`（葬送的芙莉莲）、`animeko`（葬送的芙莉莲）、`lanerc`（葬送的芙莉莲）、`5dm`（沉默魔女的秘密）、`custom`（庆余年）、`tencent`（子夜归）、`iqiyi`（赴山海）、`imgo`（锦月如歌）、`youku`（黑白局）、`migu`（低智商犯罪）、`sohu`（风生水起）、`leshi`（甄嬛传）、`xigua`（大宋提刑官）、`maiduidui`（寻秦记）、`aiyifan`（子夜归）、`hanjutv`（请回答1988）、`bahamut`（胆大党） |
   | `search`：实际搜索并校验标题命中；不宣称下游弹幕已通过 | `360`、`douban`、`tmdb`（需 `TMDB_API_KEY`） |
   | 按测试策略固定跳过 | `vod`、`other`（保留矩阵条目并显示 `SKIP`，不发送源请求） |
   | 缺配置跳过 | `dandan` 需同时提供 `DANDANPLAY_ACCOUNT` 和 `DANDANPLAY_PASSWORD`；`custom` 需 `CUSTOM_SOURCE_API_URL`；`tmdb` 需 `TMDB_API_KEY`。Bilibili Cookie 非必需，但匿名请求可能被限流 |
   | `unsupported`：跳过，不计入通过 | `local`（Forward 构建明确排除了服务端本地存储）、`other`（无搜索/详情入口且按策略固定跳过） |

   > HTTP 测试桥透传 `encoding`，按显式编码、响应 charset、UTF-8 的顺序解码；`auto` 使用响应 charset。搜狐的 GBK/GB2312 剧集响应在 Swift 原生层解码。Forward 的 JavaScriptCore 不提供 `TextEncoder` / `TextDecoder`，bundle 内的 `custom-polyfill` 会为 dan-any Lite 注入 UTF-8 实现，HTTP 响应编码仍由原生桥处理。`pnpm test:rex-jsc` 还会离线验证原生解码、JSONP、显式 Base64 和编码错误处理。

   > 联网失败请结合 `--report` 中的请求状态和日志判断：西瓜移动搜索偶发返回 HTTP 500，源内仅对 500/502/503/504 重试一次，并绕过请求内失败响应缓存；持续失败明确记录 HTTP 状态，不再当作正常无结果。埋堆堆搜索可能短时返回 HTTP 200、`msgType:0` 但 `searchResultList:[]`，这表示上游本次返回空结果，不等于签名错误；实测同一出口、同一签名下结果会在完整数据（约 55KB）与空列表（117 bytes）之间波动，带根路径 `Referer` 时更容易被判为空，因此源内固定使用搜索页 `Referer` 和 Chrome 浏览器请求上下文，并对空结果按 1000ms、2500ms、5000ms、8000ms（约 16.5s）分级重试，单次请求超时 8s；恢复时日志会标注“空结果重试 N 次后恢复”，连续 5 次仍为空才结束，并记录关键词字数、非 ASCII 字数与响应字节数——关键词字数正常而响应只有 117 bytes 即可判定为上游按出口 IP 的软性降级，不是关键词编码问题。不通过固定 ID、改测试片名或无限重试掩盖。可用 `--sources xigua,maiduidui --report /tmp/rex-two-sources.json` 单独复查；一次 PASS 不保证上游持续可用。
   > HTTP 测试桥默认跟随重定向，`allow_redirects: false` 时保留原始 302 和 `Location`，供 NipaPlay 关联弹幕链接解析；策略按请求隔离。离线 JSC 检查使用本机临时 HTTP 服务验证重定向，不访问外部站点。诊断不采集登录/认证接口的 `upstreamCode`，其他接口仅记录数字或短状态枚举，避免输出登录响应中的长 `code` 数据。
   > 这仍是 macOS JSC + 模拟 Widget 宿主，不是 Rex iOS App；HTTP 桥同步等待原生请求，不校准真实 App 的并发调度、iOS 引擎版本或网络环境。上游返回成功和兼容层断言通过，也不能证明已覆盖所有 Rex 真机故障。
   > CI 使用 `.nvmrc` 里的 Node 版本，执行 `pnpm install --frozen-lockfile` 和 `pnpm test`；不需要 secrets 或外部 Redis，fork PR 同样会跑。缓存集成测试的子进程使用 Node 自带的 `--experimental-test-module-mocks`。
   > 全新 clone 里没有 `config/.env`（仅跟踪 `config/.env.example`），相关用例会自行临时生成并清理，无需手工准备。

   > `apis/match-regression.test.js` 固化了种子 `575` 的 3000 组离线匹配场景：524 个 `S00E*` 场景全部作为负例，断言普通 TV 不得冒充特别篇；其余 2476 个场景中保留 1277 个旧命中、13 个经过验证的年份补偿白名单和 1186 个旧未命中。旧基线中的 426 个 S00 假阳性改为未命中，45 次旧 AI 调用也因特别篇前置过滤不再发生；测试同时检查搜索、详情、AI 和真实网络调用次数。该测试随 `pnpm test` 执行，使用固定预期，不依赖运行时 Git 或 `HEAD`。基准来源与维护方式见 [匹配回归基准说明](danmu_api/tests/fixtures/match-regression-seed-575.md)。

   > `apis/match-title-cleanup.test.js` 补充括号命名和旧配置兼容测试，包含修改前保存的 39 组固定基准、14 组组合回归基准、420 组配置交叉基准及 17 组历史上下文基准，并覆盖不清空状态的连续年份请求；查询词清理、新规则生效等有意变化单独断言，详见 [匹配标题清理基准说明](danmu_api/tests/fixtures/match-title-cleanup.md)。

   > `apis/match-cache-lifecycle.test.js` 覆盖括号/点号混合请求、缓存候选缺集、收藏增删刷新、旧映射和并发冷/热请求；缓存工具测试同时校验按标题失效的边界。

   > `apis/match-favorite-identity.test.js` 覆盖多年份收藏并存、旧键去重、持久化恢复、刷新计划保留、版本单独删除，以及手动偏移和 AI 的缓存优先行为。

   > `apis/favorite-season-refresh.test.js` 覆盖分季收藏升级/恢复、季号优先级、刷新版本校验、续季首播年份刷新兼容、多季完整性，以及刷新期间删除的冲突保护。

5. **测试 API**：
   使用 Postman 或 curl 测试：
   - `GET http://{ip}:9321/87654321`
   - `GET http://{ip}:9321/87654321/api/v2/search/anime?keyword=生万物`
   - `POST http://{ip}:9321/87654321/api/v2/match`
   - `GET http://{ip}:9321/87654321/api/v2/search/episodes?anime=生万物`
   - `GET http://{ip}:9321/87654321/api/v2/bangumi/1`
   - `GET http://{ip}:9321/87654321/api/v2/comment/1?format=json`
   - `GET http://{ip}:9321/87654321/api/v2/comment/1?format=json&duration=true`
   - `GET http://{ip}:9321/87654321/api/v2/comment?url=https://v.qq.com/x/cover/xxx.html&format=json`
   - `GET http://{ip}:9321/87654321/api/v2/extcomment?url=https://v.qq.com/x/cover/xxx.html&format=json`
   - `POST http://{ip}:9321/87654321/api/v2/segmentcomment?format=json` (请求体包含segment类JSON数据，示例 `{"type": "qq","segment_start":0,"segment_end":30000,"url":"https://dm.video.qq.com/barrage/segment/j0032ubhl9s/t/v1/0/30000"}` )
   - `GET http://{ip}:9321/87654321/api/logs`
   > 注意：TOKEN为默认87654321的情况下，可不带{TOKEN}请求，如`http://{ip}:9321/api/v2/search/anime?keyword=生万物`

## Forward/Rex 真机调试

[![一键安装到 Rex](https://img.shields.io/badge/%E4%B8%80%E9%94%AE%E5%AE%89%E8%A3%85-Rex-000000?style=for-the-badge)](https://rexnow.tv/widget/?url=https://gist.githubusercontent.com/huangxd-/efef37c0c3d7962d44fc02926e911362/raw/logvar-danmu.js)

正式版由 GitHub Actions 在 `main` 更新后自动构建并上传到分发 Gist，Forward 中直接用此地址安装/更新：`https://gist.githubusercontent.com/huangxd-/efef37c0c3d7962d44fc02926e911362/raw/logvar-danmu.js`

在电脑上启动实时日志接收服务：

```bash
node danmu_api/server.js
```

再在另一个终端生成可与正式插件并存的 debug bundle：

```bash
node build-forward-widget.js --debug
```

在 Forward 中安装 `dist/logvar-danmu.debug.js`，将 `debugEndpoint` 配置为带 token 的电脑局域网地址，例如 `http://192.168.1.10:9321/87654321`。不要填写 `127.0.0.1`，它在手机上指向手机自身。

真机复现时，handler 开始/结束、参数、结果摘要、`info/warn/error`、直接 `console` 输出，以及所有 HTTP GET/POST 的 URL、状态、耗时和异常会实时显示在服务端终端。相同内容也会以 `[ForwardRemote]` 前缀写入 `/api/logs`：

```text
GET http://127.0.0.1:9321/87654321/api/logs
```

服务端不会保存 trace session，也不提供回放接口。正式 bundle 不包含日志回传代码；Cookie、token 和 API key 会在上传前脱敏。日志回传失败不会影响弹幕主流程。

## Loon 插件

[![一键安装到 Loon](https://img.shields.io/badge/%E4%B8%80%E9%94%AE%E5%AE%89%E8%A3%85-Loon-0A84FF?style=for-the-badge)](https://www.nsloon.com/openloon/import?plugin=https://gist.githubusercontent.com/huangxd-/efef37c0c3d7962d44fc02926e911362/raw/danmu-loon.plugin)

与 Forward 相同路线：`build-loon-plugin.js` 用 esbuild 直接打包原代码，构建期把 HTTP、持久化、handler 等模块替换为 `loon/` 下的 Loon 版实现，生成可在 Loon 中运行的插件。假域名 `danmu.loon` 的请求被脚本拦截，调用方把代理指向 iPhone 的 Loon 代理（需开启网络共享与 MITM 选项）后访问 `http://danmu.loon/<token>/` 即可，SenPlayer 等播放器同理。

```bash
pnpm build-loon-plugin            # dist/danmu-loon.js + dist/danmu-loon.plugin
pnpm build-loon-plugin:no-ui      # 不含管理 UI，体积更小，API 不受影响
pnpm build-loon-plugin:debug      # 未压缩版，便于排查
node build-loon-plugin.js --script-url <脚本托管地址>   # 插件壳子引用远程脚本（自动更新）
```

发布版由 GitHub Actions 在 `main` 更新后自动构建并上传到分发 Gist，Loon 中直接用此地址添加插件（壳子内引用同 Gist 的脚本，更新后自动拉取新版）：`https://gist.githubusercontent.com/huangxd-/efef37c0c3d7962d44fc02926e911362/raw/danmu-loon.plugin`

插件参数：`token`（API 路径 token，强烈建议改掉默认值）、`adminToken`（管理 UI 与配置写入所需，留空则管理功能不可用）、`sources`（启用源，留空与 Docker 一致、默认 `douban,360,renren,hanjutv` 4 源；想多开在参数或管理 UI 里加，vod/custom/tmdb 还需另行配置上游或密钥）。管理 UI 在 `http://danmu.loon/<adminToken>/admin`（根路径亦可）；健康检查 `GET /ping`。收藏定时刷新由插件内每 6 小时的 cron 脚本执行到期项。

使用方式：Loon 侧需开启 MITM（插件已声明 hostname `danmu.loon`）与脚本开关。本机播放器 API 地址填 `http://danmu.loon/<token>`（http 非 https，假域名无证书）。其他设备（局域网或 Tailscale）需先在 Loon 开启网络共享及共享里的 MITM 选项，设备把 HTTP 代理指向 iPhone 的局域网/Tailscale IP:7222 后访问同一地址；建议用 PAC 只把 `danmu.loon` 导向手机、其余直连，避免全部流量绕手机。手机需在线且 Loon 运行，锁屏久了脚本可能被系统回收、偶发几秒无响应。

保留：全部源、search/match/bangumi/comment/segmentcomment/fongmi/extcomment、ASS/XML/JSON 及 dan-any Lite 文本格式、多源合并与合并规则、简繁转换、偏移、标题映射、Cookie 配置与 B 站扫码、收藏与定时刷新、本地弹幕（上传/列表/删除）、AI 验证、管理 UI 改配置（落 `$persistentStore` 即时生效，无需部署）、请求记录与接口追踪（容量内）。

裁剪（Loon 脚本环境无文件系统与长驻进程）：Redis/Upstash/本地 Redis 与多实例共享、部署运维、Bangumi-Data 数据集、dan-any Full（WASM）与二进制导出格式（`bili.pb` 等，请求时明确报错不回退 JSON）、实时日志推送、代理服务、SSRF 的 DNS 解析与 IP 固定、服务端限流/IP 黑名单、gzip/zlib/brotli 压缩的本地弹幕文件解析。

search/match 软截止（Loon 版专属，固定预算不可配置）：search 总预算 15 秒、match 总预算 20 秒、单源 search 截止 8 秒、单源分集处理截止 7 秒。超预算的慢源被舍弃、快源结果先交卷（可能漏慢源同名结果，如 dandan/maiduidui 在部分网络下会被舍弃）；预算内 HTTP 不重试、单次超时压到剩余预算。搜索/弹幕缓存默认与 Docker 一致为 3 分钟（`SEARCH_CACHE_MINUTES`/`COMMENT_CACHE_MINUTES` 可改）并跨脚本调用落 `$persistentStore`，热搜直接命中；有源被舍弃时新缓存有效期最多压到约 5 分钟。单次调用可用 `?loon_sources=bilibili,tencent` 临时覆盖启用源（单源排查用）；`GET /<token>/api/debug/loon-http-log` 返回上一请求的脱敏 HTTP 诊断与单源截止事件。

降级与已知限制：

- 持久化全部走 `$persistentStore` 并设有容量上限（收藏、缓存、本地弹幕等），超限时裁剪最旧数据或明确报错；官方未公布总容量上限。
- `$httpClient` 只回已解码文本：GBK 等编码无法还原（如搜狐标题可能出现替换字符）；二进制请求体（如上传 `.pb` 本地弹幕）可能被宿主解码损坏。
- `allow_redirects=false` 依赖宿主的 `auto-redirect` 选项，截 Location 的源（优酷、B 站短链、NipaPlay）需真机验证；B 站扫码的 Set-Cookie 捕获同样依赖宿主回传的响应头。
- 取消信号只能让等待方提前放弃，底层请求仍会跑完；后台任务（落盘、AI 验证）只做有界等待，超时部分可能随脚本结束丢失。
- SSRF 防护只做主机字符串校验，没有 Node 版的 DNS 解析与 IP 固定，域名解析到内网地址的情形拦不住；不要把 Loon 版当作与 Node 版等价的安全边界。
- 宿主无真 AsyncLocalStorage，上下文隔离是单槽位近似：并发源的日志归属、追踪记录可能串台（不影响弹幕结果本身）。
- 本地弹幕存储无并发索引锁：同一时刻并发上传/删除可能互相覆盖索引，单用户顺序操作无此问题。
- 带 UI 构建约 1.9MB、无 UI 约 1.3MB，真机解析耗时与内存需实测；大弹幕响应经代理/Tailscale 传输可能较慢。

## Bun 单文件构建（实验性）

用 Node 26 和 pnpm 安装依赖，并在构建机安装 Bun 1.5.x：

```bash
pnpm install --frozen-lockfile
pnpm build:bun
pnpm test:bun-build
```

默认产物为 `dist/danmu-api`（Windows 为 `dist/danmu-api.exe`），面向当前构建平台。可通过 `--target` 交叉编译，产物名称包含目标平台，例如：

```bash
pnpm build:bun --target bun-linux-arm64-musl
# dist/danmu-api-linux-arm64-musl
```

支持的构建目标：Linux x64/arm64（glibc 与 musl；x64 使用 baseline 兼容较旧 CPU）、Windows x64、macOS x64/arm64。Linux x64/glibc 已通过独立启动测试，aarch64/musl 的前一版本构建已在 GL-MT6000 实机验证；CI 的交叉构建成功并不代表已在其他目标设备实测。

复制单文件即可运行，不需要另外安装 Node、Bun 或复制 `node_modules`。在你希望存放数据的目录里启动：首次运行会从内嵌模板生成 `config/.env`；需要本地缓存持久化时，先在同一目录建立 `.cache/`。环境变量仍优先于 `config/.env`。Node ESM、Bun 源码和 Bun 单文件的通用缓存均以启动目录为准；如果先前使用 Bun 源码从其他目录启动，旧缓存可能仍在源码目录下，不会自动搬迁或覆盖。

如果设备已安装 Bun，也可直接执行源码（先安装依赖、生成管理面板资源，再执行 `bun danmu_api/server.js`）。这一方式通常启动更快、占用内存更少；单文件侧重零依赖分发，不保证更低的 RSS。

普通 PR/main 构建在 GitHub Actions 上传各平台可执行文件（Unix 为保留执行权限的 tar.gz，Windows 为 exe）及 SHA256 校验文件。main 推送时按 Docker 相同的 `danmu_api/configs/globals.js` 中 `VERSION` 检查新版本：构建全部成功后，通过 changelogen 生成更新日志并发布 `v<版本>` GitHub Release；已发布版本不覆盖，PR 与手动构建不发布。Docker 与插件 Gist 发布流程不变。

单文件版的服务端 Full/Lite 均使用 dan-any JS 后端；管理面板的 JS 和 WASM 统计资源已内嵌，浏览器仍可使用 Full WASM。CI 在 Linux 上运行原生单文件烟雾测试，并独立验证 Bun 源码运行及 Node 最低版本：配置写入、弹幕上传、ASS、跨 cwd 缓存与重启恢复。

## 使用 Docker 运行
1. **构建 Docker 镜像**：
   ```bash
   docker build -t danmu-api .
   ```

2. **运行容器**：
   ```bash
   docker run -d -p 9321:9321 --name danmu-api -e TOKEN=87654321 danmu-api
   ```
   - 使用`-e TOKEN=87654321`设置`TOKEN`环境变量，覆盖Dockerfile中的默认值。
   - 或使用 `--env-file .env` 加载 .env 文件中的所有环境变量：`docker run -d -p 9321:9321 --name danmu-api --env-file .env danmu-api`

   > 容器内服务默认启用 IPv4/IPv6 双栈监听。通过 IPv6 从宿主机访问时，Docker 守护进程及容器网络也需要启用 IPv6；否则仍可正常使用 IPv4。

   **热更新支持**：如需支持环境变量热更新（修改 `.env` 文件后无需重启容器），请使用 Volume 挂载：
   ```bash
   docker run -d -p 9321:9321 --name danmu-api -v $(pwd)/.env:/app/.env --env-file .env danmu-api
   ```

   > **推荐**：使用 docker compose 部署可以更方便地管理配置和支持热更新，详见下方"Docker 一键启动"部分。

3. **测试 API**：
   使用 `http://{ip}:9321/{TOKEN}` 访问上述 API 接口。
   > 注意：TOKEN为默认87654321的情况下，可不带{TOKEN}请求，如`http://{ip}:9321/api/v2/search/anime?keyword=生万物`

## Docker 一键启动 【推荐】
1. **拉取镜像**：
   ```bash
   docker pull logvar/danmu-api:latest
   ```

2. **运行容器**：
   ```bash
   docker run -d -p 9321:9321 --name danmu-api -e TOKEN=87654321 logvar/danmu-api:latest
   ```
   - 使用`-e TOKEN=87654321`设置`TOKEN`环境变量。
   - 或使用 `--env-file .env` 加载 .env 文件中的所有环境变量：`docker run -d -p 9321:9321 --name danmu-api --env-file .env logvar/danmu-api:latest`

   **热更新支持**：如需支持环境变量热更新（修改 `config/.env` 文件后无需重启容器），请使用 Volume 挂载：
   ```bash
   docker run -d -p 9321:9321 --name danmu-api -v $(pwd)/config:/app/config --env-file .env logvar/danmu-api:latest
   ```

   或使用 docker compose 部署（**推荐，支持环境变量热更新**）：
   ```yaml
   services:
     danmu-api:
       image: logvar/danmu-api:latest
       ports:
         - "9321:9321"
       # 热更新支持：挂载 config/.env 文件，修改后容器会自动重新加载配置（无需重启容器）
       volumes:
         - ./config:/app/config    # config目录下需要创建.env
         - ./.chche:/app/.cache    # 配置.chche目录，会将缓存实时保存在本地文件
       restart: unless-stopped
   ```

   可以使用 watchtower 监控有新版本自动更新：
   ```yaml
   services:
     watchtower:
       image: nickfedor/watchtower
       container_name: watchtower-gx
       restart: always
       volumes:
         - /var/run/docker.sock:/var/run/docker.sock
       environment:
         - TZ=Asia/Shanghai  # 保持时区正确
       command:
         - --cleanup         # 更新后清理旧镜像
         - --interval        # 间隔参数
         - "12600"           # 30分钟（1800秒），适合测试
         - danmu-api         # 监控的目标容器名
   ```

3. **测试 API**：
   使用 `http://{ip}:9321/{TOKEN}` 访问上述 API 接口。
   > 注意：TOKEN为默认87654321的情况下，可不带{TOKEN}请求，如`http://{ip}:9321/api/v2/search/anime?keyword=生万物`

### 一键安装脚本
`bash <(curl -fsSL https://raw.githubusercontent.com/dukiii1928/danmu-install/refs/heads/main/install.sh)`

## 安卓App
请前往 @lilixu3 的项目 [danmu-api-android](https://github.com/lilixu3/danmu-api-android/releases) 下载

## 部署到 Vercel 【推荐】

### 一键部署
点击以下按钮即可将项目快速部署到 Vercel：

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/huangxd-/danmu_api&project-name=danmu_api&repository-name=danmu_api)

**注意**：请将按钮链接中的 `https://github.com/huangxd-/danmu_api` 替换为你的实际 Git 仓库地址。编辑 `README.md` 并更新链接后，推送到仓库，点击按钮即可自动克隆和部署。
- **设置环境变量**：部署后，在 Vercel 仪表板中：
  1. 转到你的项目设置。
  2. 在“Environment Variables”部分添加 `TOKEN` 变量，输入你的 API 令牌值。
  3. 保存更改并重新部署。
- 示例请求：`https://{your_domain}.vercel.app/87654321/api/v2/search/anime?keyword=子夜归`
  > 注意：TOKEN为默认87654321的情况下，可不带{TOKEN}请求，如`https://{your_domain}.vercel.app/api/v2/search/anime?keyword=子夜归`

`package.json` 的 Node 版本范围允许 Vercel 自动选择其支持的最新主版本（Node 26），不需要在控制台锁到旧版本。

### 优化点
- Settings > Functions > Advanced Setting > Function Region 切换为 新加坡/韩国/日本等，能提高访问速度，体验更优
  > hk有可能访问不了360或其他源，可以尝试切其他region
- vercel在国内被墙，请配合代理或绑定自定义域名使用

## 部署到 Netlify

> ⚠️ **风险提示：Netlify 存在封号风险！**
>
> Netlify 对将免费额度用于「API 代理 / 弹幕转发」这类服务的容忍度较低，此类用途可能被判定为违反其服务条款（ToS），轻则限速，重则**直接封禁账号**。请在知悉风险后再决定是否使用：不要把重要域名或长期服务完全押在 Netlify 上，更稳妥可优先选择 Vercel 或自建 Docker 部署。

### 一键部署
点击以下按钮即可将项目快速部署到 Netlify：

<a href="https://app.netlify.com/start/deploy?repository=https://github.com/huangxd-/danmu_api"><img src="https://www.netlify.com/img/deploy/button.svg"></a>

> 默认访问domain：https://{你的部署项目名}.netlify.app
> > 注意：TOKEN为默认87654321的情况下，可不带{TOKEN}请求，如`https://{你的部署项目名}.netlify.app/api/v2/search/anime?keyword=子夜归`

- **设置环境变量**：部署后，在 Netlify 仪表板中：
  1. 点击Project configuration。
  2. 在“Environment variables”部分点击 “Add a variable” 添加 `TOKEN` 变量，输入你的 API 令牌值。
  3. 保存更改并重新部署。

构建使用 Node 26。Netlify 会在对应 AWS Lambda 运行时可用时沿用构建版本；如站点已设置 `AWS_LAMBDA_JS_RUNTIME` 锁定旧版，请在控制台移除旧值，或在该站点支持时改为 `nodejs26.x`，再重新部署。

<a id="部署到-腾讯云-edgeone-pages"></a>

## 部署到 腾讯云 EdgeOne Makers

EdgeOne Pages 已更名为 EdgeOne Makers，现有项目无需因品牌更名迁移，本项目也无需为项目 ID 前缀变化升级部署代码。[官方更名说明](https://pages.edgeone.ai/zh/resources/announcement-makers-rename)

使用 UI 管理云端环境变量时，`DEPLOY_PLATFROM_PROJECT` 请填写控制台显示的完整项目 ID：旧项目通常为 `pages-xxxxxxxxxxxx`，新版控制台创建的项目通常为 `makers-xxxxxxxxxxxx`。两种前缀均可直接填写，请勿自行替换前缀。`DEPLOY_PLATFROM_TOKEN` 填写项目所属账号的 API Token，具体获取步骤见 [部署平台环境变量配置指南](danmu_api/ui/README.md#3-edgeone-makers-平台)。

部署链接和接口地址中仍可能保留 `pages`，无需按品牌名称自行改成 `makers`。构建端通过 `.nvmrc` 使用 Node 26；实际函数运行时由 EdgeOne 环境提供，与构建版本分开。

### 一键部署
[![使用 EdgeOne Makers 部署](https://cdnstatic.tencentcs.com/edgeone/pages/deploy.svg)](https://console.cloud.tencent.com/edgeone/pages/new?template=https://github.com/huangxd-/danmu_api&project-name=danmu-api&root-directory=.%2F&env=TOKEN)

> 注意：部署时请在环境变量配置区域填写你的TOKEN值，该变量将用于API服务的身份验证相关功能
> 
> 示例请求：`https://{your_domain}/{TOKEN}/api/v2/search/anime?keyword=子夜归`确认是否部署成功
> > 注意：TOKEN为默认87654321的情况下，可不带{TOKEN}请求，如`https://{your_domain}.vercel.app/api/v2/search/anime?keyword=子夜归`
>
> 部署的时候项目加速区域最好设置为"全球可用区（不含中国大陆）"，不然不绑定自定义域名貌似只能生成3小时的预览链接？[相关文档](https://edgeone.cloud.tencent.com/pages/document/175191784523485184)
> 
> 也可直接用国际站的部署按钮一键部署，默认选择"全球可用区（不含中国大陆）" [![使用 EdgeOne Makers 部署](https://cdnstatic.tencentcs.com/edgeone/pages/deploy.svg)](https://edgeone.ai/pages/new?template=https://github.com/huangxd-/danmu_api&project-name=danmu-api&root-directory=.%2F&env=TOKEN)
> 
<img src="https://i.mji.rip/2025/09/17/3a675876dabb92e4ce45c10d543ce66b.png" style="width:400px" />

> 如果每次访问都遇到404等问题，可能是 EdgeOne Makers 修改了访问策略，每次接口请求都转发到了新的环境，没有缓存，导致获取不到对应的弹幕，推荐用vercel/netlify部署。
> 
> 解决方法：请配置环境变量`UPSTASH_REDIS_REST_URL`和`UPSTASH_REDIS_REST_TOKEN`，开启upstash redis存储

## 部署到 Cloudflare

### 一键部署
点击以下按钮即可将项目快速部署到 Cloudflare：

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/huangxd-/danmu_api)

**注意**：请将按钮链接中的 `https://github.com/huangxd-/danmu_api` 替换为你的实际 Git 仓库地址。编辑 `README.md` 并更新链接后，推送到仓库，点击按钮即可自动克隆和部署。
- **设置环境变量**：部署后，在 Cloudflare 仪表板中：
  1. 转到你的 Workers 项目。
  2. 转到“Settings” > “Variables”。
  3. 添加 `TOKEN` 环境变量，输入你的 API 令牌值。
  4. 保存并部署。
- 示例请求：`https://{your_domain}.workers.dev/87654321/api/v2/search/anime?keyword=子夜归`
  > 注意：TOKEN为默认87654321的情况下，可不带{TOKEN}请求，如`https://{your_domain}.workers.dev/api/v2/search/anime?keyword=子夜归`

### ~~手动部署~~
~~创建一个worker，将`danmu_api/worker.js`里的代码直接拷贝到你创建的`worker.js`里，然后点击部署。~~

> cf部署可能不稳定，推荐用vercel/netlify部署。

## 部署到 Hugging Face Spaces

### Docker 部署
1. 在 Hugging Face 创建 Space，SDK 选择 **Docker**。
2. 将仓库代码推送到 Space 仓库，或在 Space 中连接/同步你的 Git 仓库。
3. 在 Space Settings > Variables and secrets 中至少添加 `TOKEN` 环境变量。
4. 如果需要在 UI 中保存环境变量并触发重启，额外添加：
   - `DEPLOY_PLATFROM_ACCOUNT`: Hugging Face 用户名或组织名
   - `DEPLOY_PLATFROM_PROJECT`: Space 名称
   - `DEPLOY_PLATFROM_TOKEN`: 具备目标 Space 写入权限的 User Access Token

- 示例请求：`https://{account}-{space}.hf.space/87654321/api/v2/search/anime?keyword=子夜归`
  > 注意：TOKEN为默认87654321的情况下，可不带{TOKEN}请求，如`https://{account}-{space}.hf.space/api/v2/search/anime?keyword=子夜归`

## API食用指南
支持 forward/senplayer/hills/小幻/yamby/eplayerx/afusekt/uz影视/dscloud/lenna/danmaku-anywhere/omnibox/ChaiChaiEmbyTV/moontv/capyplayer/kerkerker/LinPlayer/peekpili/FengMi影视 等支持弹幕API的播放器。

配合 dd-danmaku 扩展新增对 Emby Web 端弹幕的支持，具体使用方法参考 [PR #98](https://github.com/huangxd-/danmu_api/pull/98) 。

以`senplayer`为例：
1. 获取到部署之后的API地址，如 `http://192.168.1.7:9321/87654321` ，其中`87654321`是默认token（默认为87654321的情况下也可以不带token），如果有自定义环境变量TOKEN，请替换成相应的token；API地址也可直接在UI界面上点击API端点直接复制
2. 将API地址填入自定义弹幕API，在`设置 - 弹幕设置 - 自定义弹幕API`
3. 播放界面点击`弹幕按钮 - 搜索弹幕`，选择你的弹幕API，会根据标题进行搜索，等待一段时间，选择剧集就行。
<img src="https://i.mji.rip/2025/09/14/1dae193008f23e507d3cc3733a92f0a1.jpeg" style="width:400px" />
<img src="https://i.mji.rip/2025/09/14/506fd7810928088d7450be00f67f27e6.png" style="width:400px" />
<img src="https://i.mji.rip/2025/09/14/e206ab329c232d8bed225c6a9ff6f506.jpeg" style="width:400px" />
<img src="https://i.mji.rip/2025/09/14/80aa5205d49a767447f61938f2dada20.jpeg" style="width:400px" />
<img src="https://i.mji.rip/2025/09/14/9fdf945fb247994518042691f60d7849.jpeg" style="width:400px" />
<img src="https://i.mji.rip/2025/09/14/dbacc0cf9c8a839f16b8960de1f38f11.jpeg" style="width:400px" />
4. 现已支持手动搜索标题输入爱优腾芒哔咪狐乐西埋巴Ani红播放链接获取弹幕。

`uz`使用：
1. 弹幕拓展 -> 豆儿弹幕
2. 豆儿弹幕API -> 填入你的API

### XML 格式说明

API 支持返回 Bilibili 标准 XML 格式的弹幕数据，通过查询参数 `?format=xml` 指定。

**XML 格式示例**：
```xml
<?xml version="1.0" ?>
<i>
    <d p="5.0,5,25,16488046,1751533608,0,0,13190629936">有 162 条弹幕来袭~请做好准备🔥！</d>
    <d p="4.0,5,25,13818234,1751533608,0,0,84261947057">阿姐我来啦！[打call了]</d>
    <d p="5.0,1,25,16488046,1751533608,0,0,33648506749">2025-07-02打卡</d>
</i>
```

**属性 `p` 字段说明**（8个字段，逗号分隔）：
1. **时间**：弹幕出现时间（秒）
2. **类型**：1=滚动, 4=底部, 5=顶部
3. **字体**：字体大小（25=中, 18=小）
4. **颜色**：RGB 转十进制（16777215=白色）
5. **时间戳**：Unix 时间戳（秒）
6. **弹幕池**：弹幕池编号（通常为0）
7. **用户Hash**：用户唯一标识（数字格式）
8. **弹幕ID**：弹幕唯一编号（11位数字）

**使用示例**：
- 获取 JSON 格式：`GET /api/v2/comment/10001`
- 获取 XML 格式：`GET /api/v2/comment/10001?format=xml`
- 获取 JSON 并附带视频时长：`GET /api/v2/comment/10001?format=json&duration=true`
- 通过 URL 获取弹幕：`GET /api/v2/comment?url=https://v.qq.com/x/cover/xxx.html&format=json`

> 注意：
>
> ~~小幻在填写API的时候需要在API后面加上/api/v2，如http://192.168.1.7:9321/87654321/api/v2~~
> 
> （已对小幻做兼容，`/api/v2`可加可不加都可以正确处理）
> 
> 小幻在使用时可能出现掉匹配无法加载弹幕的问题，详见[这个issue](https://github.com/huangxd-/danmu_api/issues/33)，可以通过配置环境变量`UPSTASH_REDIS_REST_URL`和`UPSTASH_REDIS_REST_TOKEN`，开启upstash redis存储解决
> 
> 有很多人问FW能不能用，FW推荐直接使用插件，如果非要使用，则可以配合 `https://raw.githubusercontent.com/huangxd-/ForwardWidgets/refs/heads/main/widgets.fwd` 里的`danmu_api`插件使用

## 环境变量列表
| 变量名称      | 描述 |
| ----------- | ----------- |
| TOKEN      | 【可选】自定义用户token，不填默认为`87654321`       |
| ADMIN_TOKEN      | 【可选】系统管理访问令牌，如果未配置此值，则无法访问系统管理功能，需要先配置后在URL中填入此token才能打开系统管理。系统管理接口（`/api/env/set\|add\|del`、`/api/deploy`、`/api/cache/clear\|animes`、`/api/logs/clear`、`/api/cookie/*`、`/api/ai/verify`、`/api/nipaplay/verify`）在服务端强制要求 `ADMIN_TOKEN`：未配置时这些接口一律返回 `401`，默认 `TOKEN=87654321` 的免 token 兼容**不适用**于这些接口。升级须知：此前未配置 `ADMIN_TOKEN` 的部署，升级后需先设置 `ADMIN_TOKEN` 才能使用上述接口       |
| FAVORITE_REQUIRE_ADMIN | 【可选】收藏写入和管理接口是否必须使用 `ADMIN_TOKEN`，默认为 `false`。设为 `false` 时接受 `TOKEN` 或 `ADMIN_TOKEN`；自定义 `TOKEN` 必须在 URL 路径中显式携带，默认 `TOKEN=87654321` 时可省略。设为 `true` 时只接受已配置的 `ADMIN_TOKEN`。`GET /api/v2/favorite/list` 始终公开，无需 token。 |
| LOCAL_DANMU_NOT_REQUIRE_ADMIN | 【可选】本地弹幕上传和删除是否无需 ADMIN 权限，默认为 `false`。普通 `TOKEN` 用户可查看已导入列表。设为 `false` 时仅 `ADMIN_TOKEN` 可上传和删除，非管理员点击“选择文件”或删除按钮会直接提示需要 ADMIN 权限；设为 `true` 时也允许普通 `TOKEN` 用户上传和删除。 |
| RATE_LIMIT_MAX_REQUESTS    | 【可选】限流配置：1分钟内同一IP最大请求次数，默认为`3`，设置为`0`表示不限流       |
| SOURCE_ORDER    | 【可选】源排序，用于按源对返回资源的排序（注意：先后顺序会影响自动匹配最终的返回），默认是`douban,360,renren,hanjutv`，表示douban数据排在最前，hanjutv数据排在最后，示例：`douban,renren`：只返回douban数据和renren数据，且douban数据靠前；当前可选择的源字段有 `360,vod,tmdb,douban,tencent,youku,iqiyi,imgo,bilibili,migu,sohu,leshi,xigua,maiduidui,aiyifan,hongguo,dongmanguo,jcy,renren,hanjutv,dandan,bahamut,animeko,lanerc,5dm,custom,local`。`local` 表示已上传的本地弹幕，例如 `local,douban,360` 会将本地弹幕搜索结果排在前面。       |
| SOURCE_CHANNELS    | 【可选】弹幕源请求通道与回退顺序，留空按各源默认顺序执行。格式：`源:通道1,通道2;源:通道1`，按顺序回退到首个返回有效结果的通道，示例：`bilibili:web,app,creator;youku:apk,cdn,web;iqiyi:br,z;tencent:json,pb;mango:web,opbarrage;aiyifan:app,web;xigua:main,backup;migu:web,app;renren:tv,mac,win,web`。其中 `bilibili:creator` 需 `BILIBILI_COOKIE` 含 `SESSDATA` 才会启用，`bilibili:app` 需 `BILIBILI_ACCESS_KEY`，`renren` 的配置顺序作用于弹幕接口回退（搜索/详情保留既有的分阶段编排：WIN 搜索别名、TV 详情未上线资源与平台健康路由），`renren:legacy` 作为旧网页域 `rrmj.plus` 的弹幕回退项。设备身份默认自动生成并落盘，可用 `MAIDUIDUI_DEVICE_IDENTITY` / `HONGGUO_DEVICE_IDENTITY` 以 JSON 覆盖。 |
| MERGE_SOURCE_PAIRS    | 【可选】源合并配置，配置后将对应源合并同时一起获取弹幕返回，默认为空，格式是`源字段&源字段&源字段`，示例：`dandan&bahamut&animeko,renren&hanjutv,renren`， 允许多组、允许同时存在、允许多源，允许填单源表示保留原结果，一组中第一个为主源其余为副源，副源往主源合并，主源如果没有结果会轮替下一个作为主源循环，目前允许合并的源字段有`tencent,youku,iqiyi,imgo,bilibili,migu,sohu,leshi,xigua,maiduidui,aiyifan,hongguo,dongmanguo,jcy,renren,hanjutv,dandan,bahamut,animeko,lanerc,5dm` |
| CUSTOM_MERGE_RULES | 【可选】合并映射表，用于自定义源合并行为，默认为空。<br>格式 1 (合并)：`副源剧名/S季数@来源 -> 主源剧名/S季数@来源 \| E副源集数>E主源集数`<br>格式 2 (阻断)：`副源剧名/S季数@来源 × 主源剧名/S季数@来源`<br>说明：`[/S季数]` 与 `[\|路由规则]` 为可选项，留空则交由程序判断。多个规则用分号隔开，多段路由用逗号分隔。<br>示例：<br>1. 常规合并：`天气之子@bilibili -> 天气之子@dandan`<br>2. 多集路由：`我推的孩子/S01@bahamut -> 我推的孩子/S03@dandan \| E25~E35>E25~E35`<br>3. 阻断合并：`辉夜大小姐想让我告白？～天才们的恋爱头脑战～(2020)@bilibili × 辉夜大小姐想让我告白～天才们的恋爱头脑战～ OVA(2021)【OVA】@dandan` |
| OTHER_SERVER   | 【可选】兜底第三方弹幕服务器，不填默认为`https://api.danmu.icu`，其他可选：`https://fc.lyz05.cn`，`https://dmku.hls.one`，`https://se.678.ooo`，`https://danmu.56uxi.com`，`https://dm.lxlad.com`       |
| CUSTOM_SOURCE_API_URL   | 【可选】自定义弹幕源API地址，默认为空，配置后还需在SOURCE_ORDER添加custom源       |
| VOD_SERVERS      | 【可选】VOD服务器列表，默认为空；未配置时跳过VOD查询，不发送采集请求，即使`SOURCE_ORDER`包含`vod`也不会访问任何默认站点。支持多个服务器并发查询，格式：`名称@URL,名称@URL,...`。格式示例：`自定义源@https://example.com`（仅占位，不是可用采集服务）；使用时需填写自行确认有效的上游，并在`SOURCE_ORDER`中添加`vod`       |
| VOD_RETURN_MODE      | 【可选】VOD返回模式，可选值：`all`（返回所有站点结果）、`fastest`（只返回最快的站点结果），默认为`fastest`。当配置多个VOD站点时，`all`模式会返回所有站点的结果（结果较多），`fastest`模式只返回首先响应成功的站点结果（结果较少，避免重复）       |
| VOD_REQUEST_TIMEOUT      | 【可选】VOD服务器单个请求超时时间（毫秒），防止慢速或失效的采集站阻塞搜索，默认为`10000`（10秒），建议值：`5000-15000`。由于`fastest`模式只返回最快响应的站点，可以设置较大的超时时间给慢速站点更多机会       |
| BILIBILI_COOKIE      | 【可选】b站cookie（填入后能抓取完整弹幕和启用港澳台App接口），如 `buvid3=E2BCA ... eao6; theme-avatar-tip-show=SHOWED`，请自行通过浏览器或抓包工具抓取，热心网友测试后，弹幕获取实际最少只需取 `SESSDATA=xxxx` 字段，但如果需要使用港澳台区域稳定的App搜索接口还需要`bili_jct=xxxx`或`access_key=xxxx` 字段，不知道怎么获取cookie的，可以从工具 [cookie-butler](https://cookie-butler.do-u.me) 获取    |
| BILIBILI_ACCESS_KEY      | 【可选】B站 App access_key，用于 App 弹幕通道 `x/v2/dm/list/seg.so`（`SOURCE_CHANNELS=bilibili:app` 时生效）；creator 通道则需 `BILIBILI_COOKIE` 含 `SESSDATA`       |
| DOUBAN_COOKIE      | 【可选】豆瓣cookie，用于豆瓣相关接口请求，配置后可降低豆瓣接口风控影响，提升搜索/详情获取的稳定性。填写浏览器中已登录豆瓣后的完整 Cookie 字符串即可，格式示例：`bid=xxxx; ll="118282"; ...`。如遇到豆瓣搜索不稳定、返回异常或频繁验证，建议优先补充该变量       |
| YOUKU_CONCURRENCY    | 【可选】youku弹幕请求并发数，用于加快youku弹幕请求速度，不填默认为`8`，最高`16`       |
| TENCENT_CONCURRENCY    | 【可选】tencent弹幕分片请求并发数，用于防止长视频整集弹幕一次性发起过多上游请求，不填默认为`100`，最高`200`       |
| IQIYI_CONCURRENCY    | 【可选】iqiyi弹幕分片请求并发数，用于防止长视频整集弹幕一次性发起过多上游请求，不填默认为`100`，最高`200`       |
| DANDANPLAY_ACCOUNT      | 【可选】弹弹play账号（dandan 源使用）。与密码同时填写后开启 [NipaPlay](https://github.com/AimesSoft/NipaPlay-Reload) 中转弹弹play辅助服务，使用 NipaPlay 获取弹幕与兜底，解决默认服务端无弹幕与更新缓慢的问题，并开启弹弹聚合弹幕实时拉取功能（实时拉取注意：需先开启对应源；指向的平台视频若已下架将无法获取；含巴哈姆特平台时需确保能够连通巴哈）       |
| DANDANPLAY_PASSWORD      | 【可选】弹弹play密码（dandan 源使用），与账号同时填写后开启 [NipaPlay](https://github.com/AimesSoft/NipaPlay-Reload) 中转弹弹play辅助服务（UI 配置页提供连通性测试）       |
| HONGGUO_DEVICE_IDENTITY      | 【可选】红果短剧设备身份 JSON 覆盖（默认自动生成并落盘），格式：`{"deviceId":"...","iid":"...","cdid":"...","openudid":"..."}`       |
| MAIDUIDUI_DEVICE_IDENTITY      | 【可选】埋堆堆设备身份 JSON 覆盖（默认自动生成并落盘），格式：`{"deviceNum":"..."}`       |
| MAIDUIDUI_WEB_TOKEN      | 【可选】埋堆堆网页登录态 `webToken`（Cookie `wtkofmdd`，需真实登录获取，填写后按官方带 token 签名启用网页搜索通道，不可自动生成）       |
| PLATFORM_ORDER    | 【可选】自动匹配优选平台，按顺序优先返回指定平台弹幕，默认为空，即返回第一个满足条件的平台，示例：`bilibili1,qq`，表示如果有b站的播放源，则优先返回b站的弹幕，否则就返回腾讯的弹幕，两者都没有，则返回第一个满足条件的平台，当配置合并平台的时候为指定期望的合并源；当前可选择的平台字段有 `qiyi, bilibili1, imgo, youku, qq, migu, sohu, leshi, xigua, maiduidui, aiyifan, hongguo, dongmanguo, jcy, renren, hanjutv, dandan, bahamut, animeko, lanerc, 5dm, custom`  |
| TITLE_PLATFORM_MAP | 【可选】只为指定剧优选来源，适用于该剧各季。例如 `宝珠->imgo;航海王->dandan&bilibili1`：播放《宝珠》优先芒果；若芒果缺第 2 集、腾讯有第 2 集，播放第 2 集时选腾讯，不会用芒果第 3 集代替。未配置的剧保持原有匹配和返回顺序。按播放器请求的完整剧名识别；启用 `TITLE_TO_CHINESE` 时仍按翻译前的剧名配置。缩短的搜索词、映射目标和搜索结果不会触发另一部剧的规则。若播放器使用别名，需要为该别名单独配置。系统设置的「匹配配置」可选择平台或已配置的合并组合。`/api/v2/match` 中季集映射指定的平台、请求的 `@平台` 优先于本表，本表优先于 `PLATFORM_ORDER`。搜索、分集、详情和 FongMi 优先展示该剧的指定来源；电影按实际链接选择首选来源。不会启用新源或强制合并。 |
| TITLE_NOISE_FILTER    | 【可选】剧名杂音清理规则，按正则表达式清理搜索与匹配阶段的剧名杂音词（如`百花杀（真彩）`→`百花杀`），默认值如下，设为空值可禁用      |
| ANIME_TITLE_SIMPLIFIED    | 【可选】是否在搜索时将繁体剧名标题自动转换为简体，适用于繁体标题搜索，默认值：false（不转换），可选值：`true`、`false`       |
| TITLE_TO_CHINESE    | 【可选】是否在match自动匹配时将外语标题转换成中文标题，适用于网盘没有刮削的资源，默认值：false（不转换），说明：需配合TMDB_API_KEY使用       |
| TITLE_MAPPING_TABLE    | 【可选】本机剧名映射表（优先级高于远程表），用于自动匹配、FongMi、收藏时替换标题进行搜索；精确标题优先，未命中时会忽略标题尾部括号年份再匹配（如 `变形金刚3：月黑之时(2011)` 可命中 `变形金刚3：月黑之时`），手动搜索保持原始关键词。格式：原始标题->映射标题;原始标题->映射标题;... ，例如："唐朝诡事录->唐朝诡事录之西行;国色芳华->锦绣芳华"       |
| TITLE_MAPPING_TABLE_URL | 【可选，默认关闭】远程剧名映射表 TXT 地址。本机 `TITLE_MAPPING_TABLE` 优先；Node/Docker 首次使用后缓存到 `.cache/title-mapping-remote.json`，每天北京时间 05:30 后台更新；Serverless 冷启动后的首次标题匹配会同步下载，最长约等待 5 秒，成功后复用当前实例内存。示例：`https://raw.githubusercontent.com/xlmc/danmu-mapping/main/Word/2026.txt`       |
| AUTO_MATCH_MAPPING_TABLE    | 【可选】自动匹配映射表，仅作用于 `POST /api/v2/match`，多条规则用分号分隔。开放映射 `永生 S05E02 -> 永生 S01E58` 会在源第 5 季内按集数递增映射；同标题同季度可配置多个开放规则，后面起始集数的规则会从该集开始覆盖前面的规则，例如 `一念永恒 S01E53 -> 一念永恒 S02E01;一念永恒 S01E107 -> 一念永恒 S03E01`；有限范围 `永生 S05E02~03 -> 永生 S01E58~59` 只映射包含两端的等长范围。源侧支持 `S00E01` 特别篇映射到正常季集，如 `灵笼 S00E01~01 -> 灵笼 S01E07~07`；目标侧仍须使用 `S01+`。支持目标结果优选 `海贼王 S02E01 -> 航海王(1999)【动漫】 S01E62` 和平台优选 `航海王 S01E01 -> 航海王 S01E01 @qiyi`。同一输入优先采用有限范围规则，规则起始集数相同按配置顺序；整体优先级为当前源季手动偏好 > 本映射表 > `TITLE_MAPPING_TABLE` > 普通匹配，`default` 偏好不阻断映射。限定候选不可用时回退同目标标题，映射目标失败时按原始请求重新匹配。普通搜索、收藏缓存和弹幕时间偏移不受影响。       |
| AUTO_MATCH_MAPPING_TABLE_URL | 【可选，默认关闭】远程季集映射表 TXT 地址。本机 `AUTO_MATCH_MAPPING_TABLE` 优先；支持 GitHub 文件页、Gist、jsDelivr 和 HTTP/HTTPS 直链，内容格式与本机映射表一致。Node/Docker 会缓存到 `.cache/auto-match-mapping-remote.json`，每天北京时间 05:30 后台更新；Serverless 首次匹配会在后台下载，不阻塞当前请求，下载完成后由后续请求使用，仅保存在当前实例内存中。管理员可携带 `ADMIN_TOKEN` 调用 `POST /api/auto-match-mapping/refresh` 立即刷新当前实例。       |
| ANIME_TITLE_FILTER    | 【可选】剧名过滤规则，用于按正则表达式对剧名进行过滤，适用于过滤一些不需要的剧集，需开启ENABLE_ANIME_EPISODE_FILTER，默认值：空（不过滤），格式：使用 \| 分隔多个关键词，例如：广告\|预告\|无关剧名       |
| EPISODE_TITLE_FILTER    | 【可选】剧集标题正则过滤，按正则关键字对剧集或综艺的集标题进行过滤，适用于过滤一些预告或综艺非正式集，只支持match自动匹配，默认值如下 |
| ENABLE_ANIME_EPISODE_FILTER    | 【可选】控制手动搜索的时候是否根据ANIME_TITLE_FILTER进行剧名过滤以及根据EPISODE_TITLE_FILTER进行集标题过滤，默认为`false`（禁用），启用后 GET /api/v2/bangumi/{id} 和 GET /api/v2/search/anime 接口会过滤掉预告、花絮等特殊集，以及名称包含特殊关键词的动漫。       |
| STRICT_TITLE_MATCH    | 【可选】是否启用严格标题匹配模式，默认为`false`（宽松模糊匹配），启用后只匹配标题开头或完全匹配的结果。例如：搜索"遮天"时，`false`会匹配"古惑仔3之只手遮天"，`true`只匹配"遮天"、"遮天 第一季"等。可选值：`true`、`false`       |
| AI_BASE_URL      | 【可选】AI服务的基础URL地址，用于配置AI相关功能的API端点，不填默认为https://api.openai.com/v1       |
| AI_MODEL      | 【可选】AI模型名称，指定使用的AI模型，不填默认为gpt-4o       |
| AI_API_KEY      | 【可选】AI服务的API密钥，用于身份验证，默认为空，需手动填写       |
| AI_MATCH_PROMPT      | 【可选】AI匹配提示词，用于自定义AI匹配行为，不填提供默认提示词，提示词如下       |
| USE_BANGUMI_DATA      | 【可选】[Bangumi Data](https://github.com/bangumi-data/bangumi-data) 数据辅助开关，默认值：`false`（关闭），开启后将动画元数据缓存至本地或内存中给源调用，提升动画源的检索速度与匹配精准度并补全特定数据与番剧（本地和Docker部署使用时请先挂载.cache目录获得最佳体验，云部署使用时会将数据缓存至临时内存中如果体验不佳请关闭）       |
| BLOCKED_WORDS    | 【可选】弹幕屏蔽词列表，默认为空，多条规则用逗号分隔（中英文逗号均可，逗号前后空格会自动忽略）。每条规则支持两种写法：正则 `/正则/` 或 `/正则/i`（可带 i/m/s/u 等标志），或直接写纯文本词（按字面匹配）。示例如下       |
| GROUP_MINUTE    | 【可选】合并去重分钟数，表示按n分钟分组后对弹幕合并去重，默认为1，最大值为30，0表示不按分钟合并（多源组合仍按同一时间点去重）       |
| DANMU_LIMIT    | 【可选】等间隔采样限制弹幕总数，单位为k，即千：默认 0，表示不限制弹幕数，若改为5，弹幕总数在超过5000的情况下会将弹幕数控制在5000       |
| DANMU_SIMPLIFIED_TRADITIONAL    | 【可选】弹幕简繁体转换设置：default（默认不转换）、simplified（繁转简）、traditional（简转繁）       |
| CONVERT_TOP_BOTTOM_TO_SCROLL    | 【可选】是否将顶部和底部弹幕转换为浮动弹幕，默认为`false`（不转换），启用后顶部弹幕（ct=5）和底部弹幕（ct=4）会被转换为浮动弹幕（ct=1），可选值：`true`、`false`       |
| CONVERT_COLOR    | 【可选】弹幕转换颜色配置，默认为`default`（不转换），`white` 将所有非白色的弹幕颜色转换为纯白色，`color` 将所有白色弹幕转换为随机颜色（包含白色），可选值：`default`、`white`、`color`       |
| COLOR_POOL    | 【可选】自定义颜色池（`CONVERT_COLOR`为`color`时生效），不配置使用默认颜色池（白、红、橙、黄、绿、青、蓝、紫、粉），格式：十进制颜色值逗号分隔，例如：`16711680,65280,255,16776960`       |
| GRADIENT_CHANCE    | 【可选】渐变色弹幕概率（`CONVERT_COLOR`为`color`时生效），单位百分比 0-100，默认 `0`（关闭），弹幕按此概率从渐变色带取色（随出现时间平滑流转）       |
| GRADIENT_COLORS    | 【可选】渐变色带（`CONVERT_COLOR`为`color`时生效），可填皮肤名：`bilibili`（默认）/`sweet`/`cyber`/`sunset`/`ocean`/`mint`/`rainbow`，或十进制颜色值逗号分隔（至少 2 个）       |
| LIKE_SWITCH    | 【可选】弹幕点赞数显示开关，默认为`true`（开启），开启后会在弹幕内容后显示点赞数标记，≥5 才显示，避免低赞干扰       |
| DANMU_WATERMARK_TEXT    | 【可选】弹幕关键词水印，留空表示关闭，非空即启用。建议 2-60 个字符；水印会混入已有真实弹幕，并在字符间插入零宽字符，降低被固定关键词简单屏蔽的风险       |
| DANMU_WATERMARK_SECRET    | 【可选】水印溯源签名密钥，建议至少 16 个字符、优先 32 个以上。用于生成资源与分钟级时间的 HMAC 溯源签名，不会以明文返回；留空时只显示可见水印，不生成溯源签名       |
| DANMU_WATERMARK_INTERVAL    | 【可选】水印注入间隔（秒），默认 `300`，范围 `30-1800`，每次注入会加入少量随机抖动，避免水印位置完全固定       |
| DANMU_OFFSET      | 【可选】弹幕时间偏移配置，用于解决弹幕与视频不同步的问题。格式：剧名:秒（全剧偏移）或 剧名/季:秒（整季偏移）或 剧名/季/集:秒（单集偏移），支持指定来源：剧名@来源:秒 或 剧名/季@来源1&来源2:秒（不指定来源则对所有来源生效），多条用逗号分隔。例如：`overlord/S01:90, re-zero/S02@bilibili:120, re-zero/S02/E03@dandan&bilibili:10`。正数表示弹幕延后（向右），负数表示弹幕提前（向左）。支持百分比模式，在路径/来源末尾添加 `%`，例如：`东方/S03/E02@tencent%:11`，按 `原时间 * (视频时长 + 偏移秒数) / 视频时长` 计算新的弹幕发送时间。       |
| HONGGUO_MERGE_ALL_EPISODES | 【可选】红果短剧是否将所有集弹幕按集号合并为一集返回，默认为`false`。启用后每集弹幕时间会累加前面各集时长，搜索结果保留真实集数并在剧集列表中显示“全集（共 N 集）”；管理页获取全集前会再次确认，并通过分片请求降低长连接超时概率       |
| DAN_ANY_MODE | 【可选】`dan-any` 解析与转换模式，默认为`auto`。可选值：`auto`（按有效内存、V8 堆上限和 CPU 自动选择）、`dual`（前台轻量 + 后台全量热切换；低配/堆预算不足时保留 Lite）、`lite`（仅轻量引擎，内存与延迟最低）、`full`（直接全量引擎；低堆限或大批量任务超出 V8 堆预算时会拒绝并报错）。大量弹幕或低版本 Node（尤其 Node 18）使用 `full` 时可能耗时数秒至数十秒；通常优先使用 `auto` |
| DAN_ANY_BACKEND | 【可选】`dan-any` 计算后端，默认为`auto`。可选值：`auto`（按设备内存水位、任务与 WasmGC 能力自动选最优后端，低内存环境不预热 WASM 防 OOM）、`wasm`（优先 WebAssembly）、`js`（强制纯 JS 后端） |
| DAN_ANY_NATIVE_DOWNGRADE | 【可选】`dan-any` 高级弹幕（如 B 站 mode 7/BAS）降级策略，默认为`raw_text`。可选值：`raw_text`（优先提取展示正文，无法解析的可打印文本保留原文；Lite 使用 dan-any 3.6.8 原生降级插件，B 站结构化 JSON/代码/BAS 若无法提取正文则丢弃，不显示原始载荷）、`drop`（丢弃无法解析的高级弹幕）、`off`（关闭降级插件） |
| DAN_ANY_EXPORT_EMBED | 【可选】`dan-any` 平台格式导出元数据模式，默认为`default`。可选值：`default`（沿用适配器默认）、`embed`（嵌入无损还原元数据）、`lossy`（仅保留有损扩展）、`none`（纯净原生导出，不附带 `dan_any` 扩展字段） |
| DANMU_OUTPUT_FORMAT    | 【可选】弹幕输出格式，默认为`json`，可选值：`json`、`xml`、`ass`及所有 `dan-any` v3 支持的可导出格式，查询参数`?format=...`优先于环境变量       |
| ASS_FONT_NAME | 【可选】ASS 字体，默认`Microsoft YaHei`，可选择常用字体预设或输入任意字体名，需播放器系统已安装；空值回退默认字体 |
| ASS_FONT_SIZE | 【可选】ASS 字号，默认`40`，范围`12-96` |
| ASS_BOLD | 【可选】ASS 粗体开关，默认`false` |
| ASS_RESOLUTION | 【可选】ASS 画布分辨率，默认`1080p`，可选`720p`、`1080p`、`4k`；字号、描边、行距和边距按 1080p 基准自动等比缩放 |
| ASS_OUTLINE | 【可选】ASS 字幕描边宽度，默认`2`，范围`0-10`，随分辨率等比缩放 |
| ASS_LINE_GAP | 【可选】ASS 上下轨道间距，默认`2`，范围`0-20`，随分辨率等比缩放 |
| ASS_SIDE_MARGIN | 【可选】ASS 左右留白，默认`2`，范围`0-20`，随分辨率等比缩放 |
| ASS_OPACITY | 【可选】ASS 不透明度百分比，默认`100`，范围`0-100` |
| ASS_DISPLAY_AREA | 【可选】ASS 滚动弹幕可用高度百分比，默认`40`，范围`10-100`，不影响底部弹幕贴底（底部保留按分辨率缩放的 60px 字幕安全边距） |
| ASS_TOP_AREA | 【可选】ASS 顶部弹幕可用高度百分比，默认`0`表示跟随 `ASS_DISPLAY_AREA`，范围`0-100`；设为`100`时顶部固定弹幕占满画布并挤掉底部弹幕 |
| ASS_BOTTOM_IGNORE_RESERVE | 【可选】ASS 底部弹幕忽略底部字幕安全边距并贴到画布底边，默认`false` |
| ASS_SCROLL_DURATION | 【可选】ASS 滚动弹幕时长，默认`10`秒，范围`1-30` |
| ASS_STATIC_DURATION | 【可选】ASS 顶部/底部弹幕时长，默认`5`秒，范围`1-30` |
| DANMU_PUSH_URL    | 【可选】弹幕推送地址，示例 `http://127.0.0.1:9978/action?do=refresh&type=danmaku&path=`       |
| LOCAL_CACHE_ENABLED    | 【可选】Node/Docker 通用文件缓存开关，默认为 `true`，需已有 `.cache` 目录；设置 `false` 后不读取或写入通用文件缓存，包括收藏与定时计划；已配置 Upstash 时仍可持久化。不影响本地弹幕文件、Bangumi Data、内存缓存或 Redis。运行中开启时保存当前内存，不自动导入旧文件。       |
| SEARCH_CACHE_MINUTES    | 【可选】搜索结果缓存时间（分钟），默认为`3`，避免短期内重复的不必要API请求，同时保证获取最新的结果列表，可根据需要调整：Vercel/Cloudflare建议`1-5`分钟，Docker可设置`5-30`分钟，设置为`0`表示不缓存       |
| COMMENT_CACHE_MINUTES    | 【可选】弹幕缓存新鲜期（分钟），默认 `3`；过期但尚在保留窗口内的非空缓存先返回旧数据，再合并并发刷新。同一服务实例中，后台刷新失败后同一缓存键冷却 60 秒，期间仍返回旧数据。设置 `0` 停用缓存 |
| COMMENT_CACHE_PREWARM_FORMATS | 【可选】与 DanUni V3 一起预热的输出格式，逗号分隔，默认 `json,xml`，填写 `none` 仅预热 V3。未列出的格式按同一资源第 2 次请求晋升；首次只转换，不缓存转换结果或重抓弹幕 |
| COMMENT_CACHE_MAX_MB | 【可选】弹幕缓存容量（MiB），默认 `64`。进程内与本地文件各自按最近最少使用（LRU）淘汰，不延长有效期；Redis 总容量由 Redis 服务管理，建议为缓存实例设置适用的 LRU 淘汰策略 |
| COMMENT_CACHE_MIN_COUNT    | 【可选】弹幕缓存最少条数，默认为`100`。低于该条数时重新获取；若旧缓存比新结果更多，则请求失败或结果不足时保留旧缓存。设置为`0`可关闭条数下限 |
| COMMENT_CACHE_PERSIST    | 【可选】弹幕与热门转换格式的二级持久化开关，默认 `true`。Redis 或 `.cache` 文件缓存可保存 Gzip 压缩的 DanUni V3 及兼容字段，既有缓存仍可读取。有效 Full 通常优先，但不会盖过更新的强刷结果；显式 `dual` 通常只持久化 Full，强刷时也可写入 Lite |
| BANGUMI_DATA_CACHE_DAYS    | 【可选】指定 Bangumi Data 数据有效期(天)，默认为：`7`，超过有效期后会下载更新，设置0则每次请求时强制异步更新（需开启`USE_BANGUMI_DATA`）'       |
| REMEMBER_LAST_SELECT    | 【可选】是否记住明确手动选择的结果，用于match自动匹配时优选上次的选择，默认为`true`。自动匹配后直接获取其返回结果不会写入偏好，选择不同结果时才会记录；如不需要，请关闭       |
| MAX_LAST_SELECT_MAP    | 【可选】最后选择映射缓存大小限制，默认为`100`，lastSelectMap最多保存的条目数，超过限制时删除最早的条目（FIFO），用于存储查询关键字上次选择的animeId，最小值100，最大值1000       |
| MAX_ANIMES    | 【可选】动漫标题缓存最大数量，默认为`100`，缓存最多保存的anime条目数，超过限制时删除最早的条目（FIFO），最小值100，最大值1000       |
| UPSTASH_REDIS_REST_URL    | 【可选】Upstash redis url，需配合UPSTASH_REDIS_REST_TOKEN使用，用于持久化原有查询信息、永久收藏和启用 `COMMENT_CACHE_PERSIST` 后的弹幕缓存，避免 serverless 冷启动丢失收藏；获取方法请参考：`https://cloud.tencent.cn/developer/article/2424508`       |
| UPSTASH_REDIS_REST_TOKEN    | 【可选】Upstash redis token，需配合UPSTASH_REDIS_REST_URL使用，用于持久化原有查询信息、永久收藏和启用 `COMMENT_CACHE_PERSIST` 后的弹幕缓存，避免 serverless 冷启动丢失收藏；获取方法请参考：`https://cloud.tencent.cn/developer/article/2424508`       |
| LOCAL_REDIS_URL    | 【可选】本地 Redis 连接 URL，用于查询数据持久化，适用于 Docker 和本地部署，格式：`redis://:password@127.0.0.1:6379/0`，默认为空（不使用本地 Redis）。       |
| UI_THEME    | 【可选】管理界面默认主题，默认为 `lavender`（经典默认）。浏览器中选择的主题会保存在本地并优先使用。可选值：`lavender`（经典默认）、`shinyo`（新叶绿）、`sakura`（哔哩粉）、`tianyi`（天依蓝）、`hatsune`（初音青）、`sakuragi`（樱木红）、`violet`（罗兰紫）、`amber`（LCL橘）       |
| LOG_LEVEL    | 【可选】日志级别，默认为`info`，可选值：`error`（仅错误）、`warn`（错误和警告）、`info`（所有日志），生产环境建议使用`warn`，调试时使用`info`       |
| PROXY_URL    | 【可选】代理/反代地址，目前只对巴哈姆特、TMDB API、bilibili、animeko、aiyifan、dandan（danmaku-anywhere 镜像弹弹play服务端）生效，支持格式：<br> 正常代理：`http://127.0.0.1:7890`，支持 `http://用户名:密码@代理地址:端口`（用户名和密码中的特殊字符需分别 URL 编码） <br> 万能反代：`@http://127.0.0.1` <br> 特定反代：`源字段@http://127.0.0.1`，目前支持的字段有：`bahamut,tmdb,bilibili,animeko,aiyifan,dandan`（bilibili字段会启用阿b的港澳台番剧的搜索与获取；dandan字段仅作用于 danmaku-anywhere 镜像弹弹play服务端，NipaPlay 中转弹弹play服务端不使用代理）<br> 混合配置/示例：`http://你的代理地址:28233,bahamut@你的巴哈反代地址,tmdb@你的tmdb反代地址,@你的万能反代地址` <br> 优先级：特定反代 > 万能反代 > 正常代理，高优先级覆盖低优先级使用。 <br> （注意：如果巴哈姆特请求不通，会拖慢搜索返回速度，如需使用bahamut源请在SOURCE_ORDER环境变量中手动添加`bahamut`）如果你使用docker部署并且访问不了 bahamut / animeko 源或 TMDB API ，请配置代理/反代地址（animeko 也可通过开启 Bangumi Data 解决）（[Netlify反代教程](https://github.com/wan0ge/bahamut-api-proxy)）；vercel/netlify/cf中理应都自然能联通，不用填写       |
| TMDB_API_KEY    | 【可选】TMDB API Key地址，目前只对巴哈姆特生效，配置后并行从TMDB获取日语原名搜索巴哈（如果TMDB条目类型不是动画或制作地区不是jp则不会进行巴哈搜索）可以解决巴哈译名不同导致的搜索无结果问题，例如大陆常用译名`间谍过家家`在巴哈译名为`間諜家家酒`，正常搜索无法搜索到，配置后可以解决这一问题但会稍微影响请求速度，[TMDBAPI](https://www.themoviedb.org/settings/api)获取方法参考：[TMDB API Key申请 - 绿联NAS私有云](https://www.ugnas.com/tutorial-detail/id-226.html)       |
| DEPLOY_PLATFROM_ACCOUNT    | 【可选】部署账号ID，调用部署服务API需要，配置后可使用UI界面配置服务，不同部署平台获取方式可查看 [部署平台环境变量配置指南](https://github.com/huangxd-/danmu_api/tree/main/danmu_api/ui/README.md#部署平台环境变量配置指南) ，docker部署和本地node部署并不需要配置      |
| DEPLOY_PLATFROM_PROJECT    | 【可选】部署项目名称或 ID，EdgeOne Makers 填控制台显示的完整项目 ID（`pages-...` 或 `makers-...`），调用部署服务API需要，配置后可使用UI界面配置服务，不同部署平台获取方式可查看 [部署平台环境变量配置指南](https://github.com/huangxd-/danmu_api/tree/main/danmu_api/ui/README.md#部署平台环境变量配置指南) ，docker部署和本地node部署并不需要配置       |
| DEPLOY_PLATFROM_TOKEN    | 【可选】部署平台token，调用部署服务API需要，配置后可使用UI界面配置服务，不同部署平台获取方式可查看 [部署平台环境变量配置指南](https://github.com/huangxd-/danmu_api/tree/main/danmu_api/ui/README.md#部署平台环境变量配置指南) ，docker部署和本地node部署并不需要配置       |
| NODE_TLS_REJECT_UNAUTHORIZED      | 【可选】在建立 HTTPS 连接时是否验证服务器的 SSL/TLS 证书，0表示忽略，默认为1       |
| IP_BLACKLIST    | 【可选】IP 黑名单列表，命中则拒绝请求。支持逗号/分号/换行分隔，支持 `/regex/` 或 `/regex/i` 正则，支持 IPv4/IPv6 CIDR，例如：`192.168.1.10,10.0.0.0/24,2001:db8::/64,/^203\.0\.113\./`       |
| SSRF_CHECK_MODE | 【可选】SSRF 出站校验模式，默认 `auto`：`auto` 按部署环境自动选择策略（本地/Docker 自建环境默认对 DNS 解析结果放行标准透明代理 FakeIP 网段 `198.18.0.0/15`、`fc00::/18`、`fdfe:dcba:9876::/64` 且跳过 IP 固定，Vercel/Netlify/EdgeOne/Cloudflare/HuggingFace 等云与 Serverless 容器自动收紧为纯严格模式）；`strict` 始终严格校验 DNS（不附带默认 FakeIP 白名单）；`host-only` 保留 URL 与重定向主机校验但跳过 DNS IP 校验（适合自定义透明代理/内网分流 DNS）。另：设置 `NODE_USE_ENV_PROXY=1`（或 `true`）会读取 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY` 走环境代理，此时目标域名不再做 SSRF DNS 解析与公网 IP 固定校验（由代理解析 DNS），请确保代理本身可信，且不要把服务暴露给不可信调用方 |
| SSRF_ALLOW_CIDRS | 【可选】SSRF DNS 解析结果额外放行的 IP/CIDR 列表（仅作用于域名 DNS 解析结果，绝不放行 URL 中的 IP 字面量；命中时跳过 IP 固定）。支持逗号/分号/换行分隔，例如：`100.64.0.0/10,198.18.0.0/15,fc00::/18`；填写 `none` 可在 `auto` 模式下关闭默认 FakeIP 放行 |

> `dan-any` 的 Lite 引擎以低内存和低延迟为优先，部分平台格式可能只保留有损/默认字段；Full 引擎可能额外写入 `dan_any` 无损还原元数据或不同的默认字段。`DAN_ANY_MODE=dual` 在后台 Full 升级完成后，同一 URL 的 JSON/XML 等导出结果可能从 Lite 形态切换为 Full 形态，这是双线热升级的预期行为；需要固定产物形态时请显式使用 `lite` 或 `full`。

```regex
# EPISODE_TITLE_FILTER 默认值
(特别|惊喜|纳凉)?企划(?!(书|案|部))|合伙人手记|超前(营业|vlog)?|速览|vlog|(?<!(Chain|Chemical|Nuclear|连锁|化学|核|生化|生理|应激))reaction|(?<!(单))纯享|加更(版|篇)?|抢先(看|版|集|篇)?|(?<!(被|争|谁))抢[先鲜](?!(一步|手|攻|了|告|言|机|话))|抢鲜|预告(?!(函|信|书|犯))|(?<!(死亡|恐怖|灵异|怪谈))花絮(独家)?|(?<!(一|直))直拍|(制作|拍摄|幕后|花絮|未播|独家|演员|导演|主创|杀青|探班|收官|开播|先导|彩蛋|NG|回顾|高光|个人|主创)特辑|(?<!(行动|计划|游戏|任务|危机|神秘|黄金))彩蛋|(?<!(嫌疑人|证人|家属|律师|警方|凶手|死者))专访|(?<!(证人))采访(?!(吸血鬼|鬼))|(正式|角色|先导|概念|首曝|定档|剧情|动画|宣传|主题曲|印象)[\s\.]*[PpＰｐ][VvＶｖ]|(?<!(鸦|雪|纸|相|照|图|名|大))片花|(?<!(退居|回归|走向|转战|隐身|藏身|的))幕后(?!(主谋|主使|黑手|真凶|玩家|老板|金主|英雄|功臣|推手|大佬|操纵|交易|策划|博弈|BOSS|真相))(故事|花絮|独家)?|衍生(?!(品|物|兽))|番外(?!(地|人))|直播(陪看|回顾)|未播(片段)?|会员(专享|加长|尊享|专属|版)?|(?<!(提取|吸收|生命|魔法|修护|美白))精华|看点|速看|解读(?!.*(密文|密码|密电|电报|档案|书信|遗书|碑文|代码|信号|暗号|讯息|谜题|人心|唇语|真相|谜团|梦境))|(?<!(案情|人生|死前|历史|世纪))回顾|影评|解说|(?<!(更|会|能|来|的|比|适合|擅长|比起))吐槽(?!.*(艺人|役|大会|担当))|(?<!(年终|季度|库存|资产|物资|财务|收获|战利))盘点|拍摄花絮|制作花絮|幕后花絮|未播花絮|独家花絮|花絮特辑|先导预告|终极预告|正式预告|官方预告|彩蛋片段|删减片段|未播片段|番外彩蛋|精彩片段|精彩看点|精彩集锦|看点解析|看点预告|NG镜头|NG花絮|番外篇|番外特辑|制作特辑|拍摄特辑|幕后特辑|导演特辑|演员特辑|片尾曲|(?<!(生命|生活|情感|爱情|一段|小|意外))插曲|高光回顾|背景音乐|OST|音乐MV|歌曲MV|前季回顾|剧情回顾|往期回顾|内容总结|剧情盘点|精选合集|剪辑合集|混剪视频|独家专访|演员访谈|导演访谈|主创访谈|媒体采访|发布会采访|陪看(记)?|试看版|短剧|精编|(?<!(Love|Disney|One|C|Note|S\d+|\+|&|\s))Plus|独家版|(?<!(导演|加长|周年))特别版(?!(图|画))|短片|(?<!(新闻|紧急|临时|召开|破坏|大闹|澄清|道歉|新品|产品|事故))发布会|巅峰时刻|坞里都知道|福持目标坞民|福利(?!(院|会|主义|课))篇|(福利|加更|番外|彩蛋|衍生|特别|收官|游戏|整蛊|日常)篇|独家(?!(记忆|试爱|报道|秘方|占有|宠爱|恩宠))|(?:坦白|复盘|解忧|走心|谈心|聊天|闲聊|唠嗑|深聊|夜聊|夜话|卧谈|圆桌|交心|八卦|爆料|真心话|盲问|老友|熟人|全女|茶话|下午茶|早茶|火锅|烧烤|烤肉|宵夜|夜宵|饭|酒|聚餐|聚会|团圆|重聚|告别|派对|露营|游戏|整蛊|桌游|剧本杀|狼人|日常|福利|加更|番外|陪看|吐槽|直播|特别|惊喜|限定|会员|专属|杀青|收官|庆功|探班|团建|年会|幕后|破冰|充电|治愈|减压|爆笑|欢乐|总结|回顾)局|(?<!(重症|隔离|实验|心理|审讯|单向|术后))观察室|上班那点事儿|周top|赛段|VLOG|(?<!(大案|要案|刑侦|侦查|破案|档案|风云|历史|战争|探案|自然|人文|科学|医学|地理|宇宙|赛事|世界杯|奥运))全纪录|开播|先导|总宣|展演|集锦|旅行日记|精彩分享|剧情揭秘(?!(者|人))|(?:^|】\s*|\]\s*)(?:[SC]|SP|OP|ED|PV)\d+(?:[\s:：\.\-]|$)

# 如果你想自定义过滤词，请新增EPISODE_TITLE_FILTER环境变量，示例如下，每个词用'|'隔开，也可参照默认值填写
测试|test
```

```plain
# TITLE_NOISE_FILTER 默认值
[（(\[［](?:臻彩|真彩|高清|标清|超清|无修|未删减|完整版|中字|字幕|助听|国配|中配|日配|粤配|港配|台配(?:版)?|台语|普通话|国语(?:版|配音)?|粤语(?:版|配音)?|日语(?:版|配音)|英语版|原声|原版)[\])）］]
```

```regex
# BLOCKED_WORDS 示例值
# 格式：多条规则用逗号分隔（中英文逗号均可）；/正则/ 或 /正则/i 为正则规则，直接写的文字按纯文本字面匹配
# 例如屏蔽纯文本词与正则混合： 剧透,广告,/^测试/,/\d{5,}/
/.{20,}/,/^\d{2,4}[-/.]\d{1,2}[-/.]\d{1,2}([日号.]*)?$/,/^(?!哈+$)([a-zA-Z\u4e00-\u9fa5])\1{2,}/,/[0-9]+\.*[0-9]*\s*(w|万)+\s*(\+|个|人|在看)+/,/^[a-z]{6,}$/,/^(?:qwertyuiop|asdfghjkl|zxcvbnm)$/,/^\d{5,}$/,/^(\d)\1{2,}$/,/^\d{1,4}$/,/(20[0-3][0-9])/,/(0?[1-9]|1[0-2])月/,/\d{1,2}[.-]\d{1,2}/,/[@#&$%^*+\|/\-_=<>°◆◇■□●○★☆▼▲♥♦♠♣①②③④⑤⑥⑦⑧⑨⑩]/,/[一二三四五六七八九十百\d]+刷/,/第[一二三四五六七八九十百\d]+/,/(全体成员|报到|报道|来啦|签到|刷|打卡|我在|来了|考古|爱了|挖坟|留念|你好|回来|哦哦|重温|复习|重刷|再看|在看|前排|沙发|有人看|板凳|末排|我老婆|我老公|撅了|后排|周目|重看|包养|DVD|同上|同样|我也是|俺也|算我|爱豆|我家爱豆|我家哥哥|加我|三连|币|新人|入坑|补剧|冲了|硬了|看完|舔屏|万人|牛逼|煞笔|傻逼|卧槽|tm|啊这|哇哦)/

# 注释如下：
/.{20,}/  # 屏蔽20字符及以上的弹幕
/^\d{2,4}[-/.]\d{1,2}[-/.]\d{1,2}([日号.])?$/  # 屏蔽日期弹幕
/^(?!哈+$)([a-zA-Z\u4e00-\u9fa5])\1{2,}/  # 屏蔽单个汉字或者字母连续出现3次及以上的弹幕（排除纯“哈”重复）
/[0-9]+.[0-9]\s(w|万)+\s*(\+|个|人|在看)+/  # 屏蔽几点几万在看的弹幕
/^[a-z]{6,}$/  # 屏蔽6个及以上连续小写字母的弹幕
/^(?:qwertyuiop|asdfghjkl|zxcvbnm)$/  # 屏蔽键盘连续行的弹幕
/^\d{5,}$/  # 屏蔽5位及以上纯数字的弹幕
/^(\d)\1{2,}$/  # 屏蔽三个及以上相同数字重复的弹幕
/^\d{1,4}$/  # 屏蔽1-4位数字的弹幕
/(20[0-3][0-9])/  # 屏蔽2000-2039年份相关的弹幕
/(0?[1-9]|1[0-2])月/  # 屏蔽月份表述的弹幕
/\d{1,2}[.-]\d{1,2}/  # 屏蔽类似时间或日期分隔的数字弹幕
/[@#&$%^*+\|/\-_=<>°◆◇■□●○★☆▼▲♥♦♠♣①②③④⑤⑥⑦⑧⑨⑩]/  # 屏蔽特殊符号或表情符号的弹幕
/[一二三四五六七八九十百\d]+刷/  # 屏蔽数字或汉字数字后跟“刷”的弹幕
/第[一二三四五六七八九十百\d]+/  # 屏蔽“第几”序号相关的弹幕
/(全体成员|报到|报道|来啦|签到|刷|打卡|我在|来了|考古|爱了|挖坟|留念|你好|回来|哦哦|重温|复习|重刷|再看|在看|前排|沙发|有人看|板凳|末排|我老婆|我老公|撅了|后排|周目|重看|包养|DVD|同上|同样|我也是|俺也|算我|爱豆|我家爱豆|我家哥哥|加我|三连|币|新人|入坑|补剧|冲了|硬了|看完|舔屏|万人|牛逼|煞笔|傻逼|卧槽|tm|啊这|哇哦)/  # 屏蔽常见互动、报到或口语化弹幕词汇
```

```shell
# AI_MATCH_PROMPT 默认值
你是一个专业的影视匹配专家，你的的任务是根据用户提供的 JSON 数据，从候选动漫列表中匹配最符合条件的动漫及集数。

输入字段说明：
- title: 查询标题
- season: 季数（可为 null）
- episode: 集数（可为 null）
- year: 年份（可为 null）
- dynamicPlatformOrder: 平台偏好列表（可为 null）
- preferAnimeId: 偏好动漫 ID（可为 null）
- animes: 候选动漫列表
  - animeId: 动漫id
    animeTitle: 动漫标题，(年份)前面才是真实的标题
    aliases: 动漫标题的别名，视情况可以作为(动漫标题)看待
    type: 类型
    year: 发布年份
    episodeCount: 总集数
    source: 弹幕来源

匹配规则 (按优先级排序):
1. 如果preferAnimeId非空，且animes存在该animeId，则返回该id对应的anime和episode
2. 标题相似度: 优先匹配标题相似度最高的条目
3. 季度严格匹配: 如果指定了季度,必须严格匹配
4. 类型匹配: episode为空则优先匹配电影，非空则匹配电视剧等
5. 年份接近: 优先选择年份接近的
6. 平台匹配：如果有多个高度相似的结果且dynamicPlatformOrder非空，则从前往后选择相对应的平台
7. 集数完整: 如果有多个高度相似的结果,选择集数最完整的

请分析哪个动漫最符合查询条件，如果指定了季数和集数，请也返回对应的集信息。
请严格按照以下 JSON 格式返回结果，不要包含任何其他内容：
{
  "animeIndex": 匹配的动漫在列表中的索引(从0开始) 或 null
}

如果没有找到合适的匹配，返回：
{
  "animeIndex": null
}
```

### 弹幕水印与溯源

设置 `DANMU_WATERMARK_TEXT` 后即启用水印，不需要额外的开关变量。服务端会在响应阶段把自定义关键词混入已有真实弹幕，并从约第 5 秒开始按 `DANMU_WATERMARK_INTERVAL`（默认 300 秒）间隔注入；缓存中仍保存原始弹幕，因此修改水印文字或间隔后无需清缓存即可生效。

可见关键词会插入零宽字符，直接搜索完整关键词通常匹配不到；去掉零宽字符后仍是原文。配置 `DANMU_WATERMARK_SECRET` 后，水印尾部还会携带不可见的 HMAC 签名，记录部署标识、资源标识和分钟级时间，可用于追踪泄露来源。资源标识分别使用 `comment:<id>`、清洗后的播放地址、`<platform>:<清洗后的播放地址>` 或 `local:<本地资源key>`。

可以用只读脚本校验返回结果：

```shell
curl -s 'http://127.0.0.1:9321/api/v2/comment/10001?token=87654321' > danmu.json
pnpm watermark:verify --secret '你的密钥' --resource 'comment:10001' --text '你的水印文字' --file danmu.json
```

脚本也支持从标准输入读取 JSON，或使用 `--url` 直接请求接口。注意：零宽字符只能提高简单关键词屏蔽的成本，无法阻止有能力归一化文本、重写弹幕或彻底代理接口的人；水印主要用于追溯泄露来源，不能替代鉴权和限流。

## 采集源及对应平台列表
| 采集源      | 平台列表 |
| ----------- | ----------- |
| 360      | qiyi, bilibili1, imgo, youku, qq |
| vod      | qiyi, bilibili1, imgo, youku, qq |
| tmdb     | qiyi, bilibili1, youku, qq, migu |
| douban   | qiyi, bilibili1, youku, qq, migu |
| tencent  | qq |
| youku    | youku |
| iqiyi    | qiyi |
| imgo     | imgo |
| bilibili | bilibili1 |
| migu     | migu |
| sohu     | sohu |
| leshi    | leshi |
| xigua    | xigua |
| maiduidui| maiduidui |
| aiyifan  | aiyifan |
| hongguo  | hongguo |
| dongmanguo  | dongmanguo |
| jcy  | jcy |
| renren   | renren |
| hanjutv  | hanjutv |
| bahamut  | bahamut |
| dandan   | [dandan](https://www.dandanplay.com/) |
| animeko  | [animeko](https://github.com/open-ani/animeko) |
| lanerc   | Lanerc |
| 5dm      | [5dm](https://www.5dm.dev/) |
| custom   | custom |
| local    | 本地上传弹幕（无播放平台） |

## 项目结构
```
├── .gitignore
├── .pr_agent.toml              # PR Agent 配置文件
├── .github/
│   └── workflows/
│       ├── docker-image.yml     # Docker 镜像构建与推送
│       ├── pr_agent.yml         # PR Agent 评论手动触发
│       ├── sync_fork.yml        # Fork 仓库自动同步
│       └── sync_hf.yml          # Hugging Face Space 同步
├── build-forward-widget.js     # 构建forward弹幕插件脚本
├── Dockerfile
├── edgeone.json                # EdgeOne Makers 配置文件
├── LICENSE
├── netlify.toml                # netlify 配置文件
├── package.json
├── README.hf.md                # Hugging Face Space 部署说明
├── README.md
├── vercel.json                 # vercel 配置文件
├── wrangler.toml               # cloudflare worker 配置文件
├── config/
│   └── .env.example            # .env 配置文件示例
├── danmu_api/
│   ├── server.js               # 本地node启动脚本
│   ├── worker.js               # 主 API 服务器代码
│   ├── tests/                  # 测试用例，目录结构与源码一一对应（pnpm test 入口）
│   │   ├── helpers/            # 共享夹具（请求/响应 mock、全局状态重置、DOM 沙箱、回归测试数据）
│   │   ├── apis/ configs/ models/ sources/ utils/ ui/  # 按模块镜像的 *.test.js
│   │   ├── worker-api.test.js  # 请求级端点测试
│   │   └── manual/             # 依赖真实数据源的手工巡检用例（不参与自动测试，需手动指定路径运行）
│   ├── apis/
│   │   ├── clients/
│   │   │   └── fongmi-api.js   # FongMi影视兼容接口
│   │   ├── dandan-api.js       # 弹弹play兼容接口函数
│   │   ├── local-danmu-api.js  # 本地弹幕上传、列表、读取和删除接口
│   │   ├── env-api.js          # 环境变量接口函数
│   │   ├── favorite-api.js     # 永久收藏的新增、列表、刷新、删除和定时刷新接口
│   │   ├── forward-trace-api.js # Forward 调试日志回传接口
│   │   └── system-api.js       # 系统管理接口函数
│   ├── configs/
│   │   ├── envs.js             # 环境变量处理脚本
│   │   ├── globals.js          # 全局变量处理脚本
│   │   └── handlers/           # 部署平台API调用及环境变量处理类
│   │       ├── base-handler.js
│   │       ├── cloudflare-handler.js
│   │       ├── edgeone-handler.js
│   │       ├── handler-factory.js
│   │       ├── huggingface-handler.js
│   │       ├── netlify-handler.js
│   │       ├── node-handler.js
│   │       └── vercel-handler.js
│   ├── models/
│   │   └── dandan-model.js     # 弹弹play数据模型
│   ├── sources/
│   │   ├── aiyifan.js          # 爱壹帆源
│   │   ├── animeko.js          # Animeko源
│   │   ├── lanerc.js           # Lanerc源
│   │   ├── 5dm.js              # 5dm源
│   │   ├── bahamut.js          # 巴哈姆特源
│   │   ├── base.js             # 弹幕源获取基类
│   │   ├── bilibili.js         # b站源
│   │   ├── custom.js           # 自定义弹幕源
│   │   ├── dandan.js           # 弹弹play源
│   │   ├── douban.js           # 豆瓣源
│   │   ├── hanjutv.js          # 韩剧TV源
│   │   ├── hongguo.js          # 红果短剧源
│   │   ├── dongmanguo.js       # 动漫共和国源
│   │   ├── jcy.js              # 囧次元源
│   │   ├── iqiyi.js            # 爱奇艺源
│   │   ├── kan360.js           # 360看源
│   │   ├── leshi.js            # 乐视视频源
│   │   ├── maiduidui.js        # 埋堆堆源
│   │   ├── mango.js            # 芒果TV源
│   │   ├── migu.js             # 咪咕视频源
│   │   ├── other.js            # 第三方弹幕服务器
│   │   ├── renren.js           # 人人视频源
│   │   ├── sohu.js             # 搜狐视频源
│   │   ├── tencent.js          # 腾讯视频源
│   │   ├── tmdb.js             # TMDB源
│   │   ├── vod.js              # vod源
│   │   ├── xigua.js            # 西瓜视频源
│   │   ├── youku.js            # 优酷源
│   │   ├── local.js            # 本地弹幕源
│   │   └── registry.js         # 弹幕源注册与实例管理
│   ├── ui/
│   │   ├── README.md           # UI系统使用说明
│   │   ├── template.js         # UI模板文件
│   │   ├── css/
│   │   │   ├── base.css.js     # 基础样式
│   │   │   ├── components.css.js # 组件样式
│   │   │   ├── forms.css.js    # 表单样式
│   │   │   ├── responsive.css.js # 响应式样式
│   │   │   └── themes.css.js   # 管理界面主题样式
│   │   └── js/
│   │       ├── apitest.js      # API测试脚本
│   │       ├── icons.js        # UI图标
│   │       ├── localdanmu.js   # 本地弹幕上传与管理脚本
│   │       ├── logview.js      # 日志查看脚本
│   │       ├── main.js         # UI主脚本
│   │       ├── preview.js      # 预览功能脚本
│   │       ├── pushdanmu.js    # 推送弹幕脚本
│   │       ├── requestrecords.js # 请求记录脚本
│   │       └── systemsettings.js # 系统设置脚本
│   └── utils/
│       ├── ai-util.js          # AI相关处理工具
│       ├── aiyifan-util.js     # 爱壹帆签名工具
│       ├── animeko-util.js     # Animeko 镜像域名发布页解析与回退工具
│       ├── lanerc-util.js      # Lanerc 签名、域名发现与加密响应工具
│       ├── auto-match-mapping-util.js # 自动匹配映射规则解析与候选筛选工具
│       ├── bangumi-data-util.js # Bangumi Data管理工具
│       ├── cache-util.js       # 缓存数据处理工具
│       ├── codec-util.js       # 编解码工具
│       ├── common-util.js      # 通用工具
│       ├── cookie-util.js      # b站 cookie获取工具
│       ├── dan-any.js          # dan-any 弹幕格式转换工具
│       ├── danmu-util.js       # 弹幕处理工具
│       ├── douban-util.js      # 豆瓣API请求工具
│       ├── favorite-schedule-util.js # 定时刷新的校验、时间计算与调度工具
│       ├── favorite-util.js    # 永久收藏缓存的匹配、增删、刷新及序列化工具
│       ├── hanjutv-util.js     # 韩剧tv加解密工具
│       ├── http-shared-ssrf.js # 弹幕地址公网校验（Node 与 Forward 共用，拒绝环回/内网/保留网段）
│       ├── http-util.js        # 请求工具
│       ├── imdb-util.js        # IMDB API请求工具
│       ├── local-redis-util.js # 本地redis工具
│       ├── log-util.js         # 日志工具
│       ├── local-danmu-parser.js # 本地弹幕文件解析与资源键工具
│       ├── local-danmu-store.js # 本地弹幕文件/Redis存储工具
│       ├── merge-util.js       # 源合并处理工具
│       ├── migu-util.js        # 咪咕工具
│       ├── nipaplay-util.js    # NipaPlay 中转弹弹play服务端工具
│       ├── offset-util.js      # 弹幕偏移工具
│       ├── pipeline-trace.js   # 请求级追踪与接口详情记录
│       ├── proxy-server-util.js # 5321 本地代理服务（目标公网校验与正向代理中转）
│       ├── redis-util.js       # redis工具
│       ├── remote-title-mapping-util.js # 远程剧名映射下载、缓存与定时刷新工具
│       ├── server-listen-util.js # IPv4/IPv6 双栈监听与 IPv4 回退工具
│       ├── time-util.js        # 时间日期工具
│       ├── tmdb-util.js        # TMDB API请求处理工具
│       └── zh-util.js          # 中文繁简转换工具
├── forward/
│   ├── custom-polyfill.js      # 自定义polyfill
│   ├── forward-widget.js       # forward弹幕插件
│   └── forward-widget.spec.js  # forward弹幕插件测试脚本（真实联网，手动执行）
├── netlify/
│   └── functions/
│       └── api.js              # netlify 中间处理逻辑
└── node-functions/
    ├── [[...path]]..js         # EdgeOne Makers 所有路由跳转指向index
    └── index.js                # EdgeOne Makers 中间处理逻辑
```

## 注意事项

### 热更新相关
- **本地运行**：修改 `config/.env` 文件后，应用会自动检测并重新加载配置（无需重启应用）。
- **Docker 部署**：需要使用 Volume 挂载 `config/.env` 文件才能支持热更新。推荐使用 docker compose 部署（见"Docker 一键启动"部分），配置 Volume 后修改配置文件容器会自动重新加载配置。
- **Vercel/Netlify/Cloudflare**：需要在平台的环境变量设置中修改，然后重新部署才能生效。
- **配置优先级**：系统环境变量 > .env 文件

### 其他注意事项
- 日志存储在内存中，服务器重启后会清空。
- `/api/logs` 中的 JSON 日志会格式化显示，带缩进以提高可读性。
- 搜索结果存储在内存中，服务器重启后会清空。弹幕缓存默认启用二级持久化；配置 `COMMENT_CACHE_PERSIST=false` 可关闭，Node/Docker 使用已启用的本地缓存或 Redis，serverless 使用 Upstash。启用 Redis 后，收藏功能也可用。
- 已支持本地redis，可通过配置 `LOCAL_REDIS_URL` 启用，只支持docker和本地部署环境。
- 搜索结果缓存默认时间为 3 分钟，可通过环境变量 `SEARCH_CACHE_MINUTES` 调整（设置为 0 表示不缓存）。
- 一键部署需要将项目推送到公开的 Git 仓库（如 GitHub），并更新按钮中的仓库地址。
- 运行 Docker 容器时，需通过 `-e TOKEN=87654321` 传递 `TOKEN` 环境变量。
- cloudflare貌似被哔风控了。
- cloudflare貌似有单次请求数量限制，会导致后半部分没有弹幕。
- 如果想更换兜底第三方弹幕服务器，请添加环境变量`OTHER_SERVER`，示例`https://api.danmu.icu`。
- 如果想使用自定义弹幕源，请添加环境变量`CUSTOM_SOURCE_API_URL`，并在`SOURCE_ORDER`环境变量中添加`custom`源。
- 本地弹幕上传的标题、年份和类型为必填项。年份从今年向下排列至 `1900` 年，默认值和最大值均为打开页面时的当前年份；类型仅可选 `tv` 或 `movie`。`tv` 的季和集均默认 `1`，`movie` 的季和集可留空。管理列表按标题、年份、类型、季归为一个剧集，支持按标题关键词搜索，展开后缩进显示各集，可编辑剧集或单集信息、单独删除文件、重新上传文件或一次删除整个剧集；编辑不会重新解析弹幕内容，同一季同一集重新上传会替换原文件，不同季独立保存。编辑后若目标资源已存在会拒绝保存。旧资源继续兼容，未填写季数的资源沿用第 1 季处理。在 `SOURCE_ORDER` 中添加 `local` 后即可搜索已上传的剧集。
- 同一部电视剧支持多选弹幕文件批量导入，共用标题、年份和季。页面从 `S01E02`、`EP02`、`第02集`、`02.xml` 等文件名识别集数，并支持逐个修改；未识别或重复的集数需要先修正。文件逐个上传，每个文件不超过 10 MB，失败后继续处理其余文件，并显示各文件结果及成功、失败数量。电影仍逐个导入。
- Node/Docker 部署的本地弹幕文件保存在 `.cache/local-danmu`，使用 Docker 时请挂载 `.cache` 目录以持久化；Vercel、Netlify、Cloudflare、EdgeOne、Hugging Face 等云端部署需要可用的 Redis 才能保存本地弹幕资源。
- 如果想搜索bilibili港澳台番剧，请开启`Bangumi Data`匹配或添加环境变量`PROXY_URL`并填写`bilibili@`字段的解析/反代服务地址，示例：`bilibili@https://233.233.233`，支持部分[公共解析服务器](https://github.com/yujincheng08/BiliRoaming/wiki/%E5%85%AC%E5%85%B1%E8%A7%A3%E6%9E%90%E6%9C%8D%E5%8A%A1%E5%99%A8)，另外港澳台区域搜索最好在`BILIBILI_COOKIE`环境变量中加入包含`bili_jct`或`access_key`字段的cookie使用App接口，如果没有会使用不稳定的web接口进行搜索。（如果你填写的服务器遇到了App接口报错说明不支持App接口，Web接口报错-500、502正常，风控严重，但只要一直搜索总会成功）
- VOD默认无上游；`VOD_SERVERS`未配置或为空时会直接跳过查询，不发出采集请求，每次跳过时记录一条`info`日志。需要使用时，在`SOURCE_ORDER`中添加`vod`，并自行配置有效的`VOD_SERVERS`，格式示例：`自定义源@https://example.com`（仅说明格式，不是可用采集服务；支持多个服务器并发查询）。
- 已有部署中手动设置的`VOD_SERVERS`（包括系统环境变量、配置文件或Forward已保存的参数）不会自动清除；若不再使用原上游，请将其清空或从`SOURCE_ORDER`移除`vod`。
- 当配置多个VOD站点时，可通过`VOD_RETURN_MODE`环境变量控制返回结果方式：`all`（返回所有站点结果）或`fastest`（默认，只返回最快的站点结果，避免结果过多）。
- 推荐vercel/netlify部署，cloudflare/edgeone不稳定，当然最稳定还是自己本地docker部署最佳。
- /api/v2/comment接口默认限流：1分钟内同一IP只能请求3次，可通过环境变量`RATE_LIMIT_MAX_REQUESTS`调整（设置为0表示不限流）。
- TMDB源请求逻辑：search tmdb -> tmdbId -> imdbId -> doubanId -> playUrl；优点：emby通过tmdb刮削，标题通过tmdb搜索，返回的信息可能更加匹配；缺点：链条过长，请求时长5-10s左右，中间一环数据有缺失，就没有返回结果。
- TMDB源在SOURCE_ORDER添加tmdb的同时，需要添加TMDB_API_KEY环境变量
- 弹幕分片下载请求已加入重试机制，重试次数为1次
- 查询数据启动时按 Local Redis > Upstash > 文件缓存恢复，空或不可用的后端会继续尝试下一级；剧集详情与 ID 索引成组恢复，完整快照优先于残缺快照，其他查询数据按键回退，剧集计数器取各后端已知的有效最大值。只有恢复存在损坏或失败、且所有后端均未提供有效计数器或剧集 ID 时，才以当前毫秒时间戳作为编号起点，降低重用未知旧编号的风险。均无可用数据时使用内存。成功读取的后端独立写入，启动读取失败的后端在本进程内暂停查询数据写入，重启后重新恢复。运行中不重新导入旧快照；每个进程首次覆盖既有查询缓存文件前保留 `.bak-*` 备份，每个文件跨重启最多两份。
- 设置界面清理缓存时，单独重置剧集编号会保留现存剧集 ID 的上界。损坏缓存被保护后，可显式清理全部查询项并在保存成功后恢复写入；仅清理部分项则需重启重读剩余数据，界面会提示。各缓存后端并发清理，Redis 清理操作使用 5 秒网络等待预算（Local Redis 包含建连时间）；持久化失败仍返回失败，并说明内存已清理和失败后端，不能视为全部清理成功。查询缓存与收藏独立加载，收藏读取失败时暂停对应后端的收藏写入，避免覆盖原快照。
- 有任何问题，如部署/环境变量配置等，可通过deepwiki对本项目进行提问，链接入口：https://deepwiki.com/huangxd-/danmu_api ，其中项目内容一般每周刷新一次

### 部署完成后在播放器填写后弹幕未生效自主排查步骤
以API示例 `http://192.168.1.7:9321/87654321` 为例（默认为87654321的情况下也可以不带token）
1. 首先确认你的api部署成功 访问 `http://192.168.1.7:9321/87654321` 有json输出
2. 检查你在播放器的填写是否正确，有无多余空格等
3. 播放器请求后，查看 `http://192.168.1.7:9321/87654321/api/logs` 日志，看请求是否有报错，比如有用户在自己软路由上搭建，但走了全局代理，导致人人等访问不了，请确保走直连
4. 如果你播放的影片片名不规范，很可能搜不到，请确保片名规范

### 关联项目
[喂饭教程1：danmu_api vercel 自动同步部署方案 - 永远保持最新版本！实时同步原作者更新](https://github.com/xiaoyao20084321/log-var-danmu-deployment-guide)

[喂饭教程2：Docker版弹幕danmu_api图文部署教程（面板安装版）](https://github.com/nekokit/danmu_api-docker-deployment-guide)

[喂饭教程3：使用Netlify反向代理巴哈姆特api，实现danmu_api项目国内直连获取巴哈姆特弹幕](https://github.com/wan0ge/bahamut-api-proxy)

[喂饭教程4：使用Vercel搭建万能反向代理，部署后请绑定自定义域名使用](https://github.com/souying/vercel-api-proxy)

[喂饭教程5：非常详细的 danmu_api 图文教程](https://bks.indevs.in)

### 特别感谢
- 开源项目 [danmaku-anywhere](https://github.com/Mr-Quin/danmaku-anywhere) 提供的[弹弹play开放平台](https://doc.dandanplay.com/open/) danmaku-anywhere 镜像弹弹play服务端使用授权

- 开源项目 [NipaPlay-Reload](https://github.com/AimesSoft/NipaPlay-Reload) 提供的[弹弹play开放平台](https://doc.dandanplay.com/open/) NipaPlay 中转弹弹play服务端使用授权

- 开源项目 [animeko](https://github.com/open-ani/animeko) 提供的弹幕API

- 开源项目 [bangumi-data](https://github.com/bangumi-data/bangumi-data) 提供的平台动画元数据

- 开源项目 [Bangumi-syncer](https://github.com/SanaeMio/Bangumi-syncer) 提供的 UI 灵感

- 开源项目 [dan-any](https://github.com/ani-uni/dan-any) 提供的弹幕格式转换工具

### 贡献者
<a href="https://github.com/huangxd-/danmu_api/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=huangxd-/danmu_api" alt="contributors" />
</a>

### 📈项目 Star 数增长趋势
#### Star History
[![Star History Chart](https://api.star-history.com/svg?repos=huangxd-/danmu_api&type=Date)](https://www.star-history.com/#huangxd-/danmu_api&Date)
