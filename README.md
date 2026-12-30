# 个人视频工作流

把一句创意拆成剧本和镜头，按预算选择生成或本地剪辑，保留镜号、可编辑素材和审片记录。适用于 macOS 上的 Codex。复杂创作先确认方案和消耗，简单任务可以直接开始。

## 新 Mac 安装

准备 Git、Node 24+、npm 和 Codex。奇镜直连登录组件需要 Swift。本地媒体检查、图片导入和原片保存需要 FFmpeg 和 FFprobe。整套安装还需要 Python 3.12。详见[换机先读](换机先读.md)。

    git clone https://github.com/w93139/personal-video-workflow.git
    cd personal-video-workflow
    zsh 安装整套工作流.command --all

只装协调技能、GoodCase 和奇镜可选 `--mcp`。只用本地剪辑和喂鱼技能可选 `--local`。安装后重开 Codex，双击「登录奇镜.command」扫码。首次安装需要联网，实际生成可能消耗平台积分。

## 2.4 的主要变化

- 默认直连奇镜已有接口，备用通道为本机 Aside。2.4.1 加入了扫码回调校验和直连复核。双击「登录奇镜.command」会先检查现有登录，显示「当前通道 direct」即可使用，无需再次扫码。重新打开画布检查实际显示需要在 Aside 登录同一账号。
- 可以只核对任务进度和账单，不改画布。本机同账号跨项目合计最多 8 项在途，回执不明不重复提交。
- [复盘退回记录](使用说明.md#复盘退回记录)区分画面问题、个人选择与技术失败。预览时提示相关检查项，保留返工前后的版本。
- [导入和取回素材](使用说明.md#导入和取回素材)支持逐张导入已授权参考图，以及将指定版本的图片或视频保存到本机。默认不上传本地目录或成片。

## 选择创作模式

单图试稿可用自由探索。多镜短片使用正式制作，按镜号绑定用户选定的资产版本，复杂动作和高成本计划先试拍一镜。默认使用 HappyWan 标准版生成 720p 视频。用户指定其他型号时按指定型号执行，旧任务沿用原型号。工作流要求新任务明确模式和预算，所有付费提交先核价，更新后请重新加载 MCP。详见[模式、授权及验收](使用说明.md#探索与正式制作)。

## 从一个镜头开始

> 一列火车驶出隧道，窗里的人终于看清对面座位。请拆成 12 秒的三个镜头，写清声音和切点，先给方案，不生成。

- [导演和拆镜](skills/goodcase-qijing/references/directing.md)与[时间线示例](skills/goodcase-qijing/references/timeline.md)用于规划、核对时长和复用素材。
- [使用说明](使用说明.md)涵盖 GoodCase 公开案例查询、奇镜模型选择、参考图、审片和预算内返工。
- [工程交接](skills/goodcase-qijing/references/portable.md)支持整理镜头表和本地素材供 LibTV 等平台使用，未实现 LibTV 自动提交。

## 更新和隐私

在已克隆的目录运行 `git pull --ff-only`。依赖或安装脚本变更时重跑原安装命令，随后重新打开 Codex。仓库不传递登录状态、任务历史、素材、模型、成片或积分授权。克隆不会开启自动上传。

## 许可与来源

Copyright © 2026 w93139。本仓库原创代码与文档采用 [GPL-3.0-only](LICENSE)。本项目独立维护，各平台名称、案例及第三方软件归原权利人所有。

[喂鱼（sakuraoxo）· weiyu-vibevideo-skills](https://github.com/sakuraoxo-clio/weiyu-vibevideo-skills) 由可选安装流程单独获取，保留 CC BY-NC-SA 4.0、NOTICE 及第三方素材许可，限个人非商业使用。GoodCase 方法参考及作者链接列在导演和拆镜说明中。Remotion 等组件遵循各自许可。
