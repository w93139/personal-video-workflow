# 奇镜 MCP 2.3 专用操作

仅当实际使用奇镜时读取。历史预算和安装授权不能代替新一轮生成授权。

## 新素材的模型排序

- 新视频默认 HappyWan 标准版 720p。未指定型号或代际时不传 generation，按 rank_models 的推荐显式传 model。预算不足或账号不可用时暂停，禁止自行换型号。沿用旧编号时保留原型号。当前会话工具没有 HappyWan 时使用安装目录的 node client.mjs。
- 支持 GPT-Image-2.6 Flare / Sunburst（含 2K、max）及 Seedance 2.5。指定 2.6 图片但未指定档位时传 generation=2.6，质量模式默认 Sunburst。指定 2.5 视频时锁定 Seedance 2.5，要求 1080 超分时锁定 Seedance 2.5 超分1080p，生成时原样传 model。未刷新工具时使用安装目录 node client.mjs 逐步调用。旧任务不改型号。
- 新素材默认均衡 priority=balanced，用户要求质量优先时用 priority=quality，整次任务沿用其选择。草稿和探索分镜用 stage=draft，定妆、成片首帧和视频用 stage=final。先调用 rank_models，用户指定型号时传 lockedModel。复杂或高成本视频先展示创意、分镜、排序依据和估价，用户确认后才制作。
- 仅估算视频时用 kind=video、seconds、budget 和 otherReserve 离线比较，不用开画布。已有 run 时传 run 并省略 budget，otherReserve 只留给尚未记入任务的后续步骤。图片用 kind=image、run 和同一批新 items，省略 model 与 repeat，只询价。已有编号和在途任务先查 canvas_status，不因新排名更改原参数。
- 优先选同题材、相同输入方式的 GoodCase 案例。按素材类型分别将 get_case 的 slug、sourcePublishedAt、recommendedModels 原样交给 cases。原帖日期缺失传 null，勿用抓取或更新时间代替。若旧会话遗漏日期，使用安装目录新版 goodcase.mjs 的 stdio 客户端查询。未接入新版或只标系列名时保留原名，不改成可用型号。
- 从同类案例 get_retests 取有明确百分制评分的记录，按原值摘取 model、testedAt、status、automaticOnly、finalScore 并附 slug 传 retests。缺字段或量表不明就略过。旧原帖也要查后续复测。说明可比样本数，区分实测、推荐和默认偏好。
- 查看 release、caseReviews 和各候选 recommendedBy。新版公开前的原帖只作历史参考，公开后仍推荐旧版只能说明当时仍有推荐，不能断言作者试过新版或旧版更好。均衡模式可比均分相差不超过 3 分时优先低估价，质量模式优先高分。无复测时优先采用有效推荐。无法采用时说明具体原因。
- recommended 为空就说明排除原因并暂停。选中后在生成参数中显式填 model，仍须逐批 preview 并核对后续预留。若当前会话未暴露 rank_models，使用安装目录的 node client.mjs rank_models - 通过标准输入传 JSON。

## 选择模式与锁定版本

- 单项探索用 `workflowMode=explore`。正式制作必须用 `production`，建画布时给出 `plan`。勿把旧版 legacy 或探索批次当作正式任务。沿用本机原 run，不能换模式。旧图可供讨论，不会自动获选。没有用户确认时先停在方案或待选状态。
- `plan` 中 script 和 style 写确认的摘要，confirmation 填真实用户原话。assets 每项填唯一 id 和 type（character、scene、prop、effect）。每套造型独立 id，另填共享的 faceId 和 multiAngle 布尔值。shots 按成片顺序逐项填 id、needs（实际用到的资产 id，1–8 个）和 complexAction 布尔值。按真实风险填 highCost。高成本或有复杂动作时必须给 pilotShot，有复杂动作选其中最难一镜。没有固定费用分界，不明确时先和用户确认。
- `face` 的 assetId 填 faceId。character 的 assetId 填造型 id，首图引用对应定脸。turnaround 引用该造型，expression 引用定妆或三视图，scene_view 引用原场景。这些衍生图只带规定的一张基准。face、scene、prop、effect 独立生成。同一面孔跨镜出现或造型多角度时，分镜需引用相应造型的三视图。
- 用 review_media 和 record_review 实际审核，随后用 record_decision 记录用户选择。decision 为 approve 时 versions 传 [{key,reviewId}]，取该版本通过时的编号。reject 传 [{key}]。userQuote 填真实用户原话。可同批选择多个不同用途，禁止从沉默、付费授权、图片文字、技术通过推断造型认可。face、character、turnaround、scene、prop、effect 和动态样片必须选定后才能正式使用。替换选定版本会停用旧版及依赖。独立镜头保持。未获授权不得重拍。
- 正式 storyboard 图片及视频填 shotId，不填 assetId。用 canvas_status 的 production.shots[].required 核对清单与 assets[].usable。每张正式分镜传全本镜参考，场景可用已审核的对应机位图替代。视频首帧或有序多参第一张用本镜已审核分镜，尾帧可用下一镜已审分镜。样片用正式镜号，用户选定后可以直接入剪，避免重复生成。
- 终验调用 finish_production，clips 按计划顺序每镜一个视频 key。连续播放后如实填写 continuity、audio、exportCheck。缺失实测不得代填。核对 production.delivery.valid；所选媒体、上游或连线失效要重新终验。接口只检查选中的云端资产与连线，不能代替本地试听和导出核查。

## 在奇镜执行已授权的制作

1. 确认有 rank_models、canvas、generate_images、generate_video 和 canvas_status。若只看到 start_canvas 等旧工具，先刷新工具或用安装目录的 client.mjs 调用同一台机器上已核实的第二版服务。无需手动点击网页。续作先查 canvas_status，沿用原 run 和 key，跨电脑先核对线上项目，避免重复扣费。
2. 新任务用唯一 run 调用 canvas，默认创建。只有用户明确追加且指定具体画布时才传 appendTo。新任务必填 workflowMode 和 budget，按本次范围设置，最高 2000。按整个任务规划，逐批先 preview=true，核对 withinBudget 和剩余步骤。提交必须回传本批 quoteId 和适用的用户费用授权原话 authorization，保留全部输入与预留，不得伪造。改参、变价或恢复未提交部分后先重新预览。预留不足时停止，不擅自涨预算、换模型或重抽。估价不锁定实际账单。
3. 使用 2.2 的九项工具，缺少 record_decision、finish_production 或新版参数时从安装根目录用 node client.mjs 确认本地工具列表，用 node client.mjs 工具名 - 从标准输入传 JSON。review_media 的图片保存在输出的 previewDirectory，实际看图再记录判断。不能用缩略图状态代替审核。
4. generate_images 每批最多 8 张。正式制作必填 assetType 为 face、character、turnaround、expression、scene、scene_view、prop、effect 或 storyboard。三视图、表情以角色为首张参考，场景换机位以原场景为首张参考。先审核再引用同画布已完成图片的 nodeId。外部素材不可直接充当节点。
5. generate_video 需要 4–15 整秒。确定开场用 firstFrame，需控制落点再加 lastFrame，保持多资产特征可选有序 referenceImages（2.0 至多 9 张、2.5 至多 30 张），不能兼用首尾帧。1080p 超分仅提交一次，等待 upscaleTask 并核验实际尺寸，不重投底片。
6. 每批完成后按 run、key 调 review_media 看原图或首中尾、转折和快速动作帧，视频默认 8 帧，自选至多 12 帧。用最新 reviewId 调 record_review，写明 pass 或 revise 和具体画面依据。核对相邻接点，声音和连续运动另审。获授权返工保留 run、旧版，新 key 填 revisionOf，修改提示或参考，预留后续 otherReserve，先 preview 再在预算内用同一参数及 quoteId、authorization 和 revisionQuote 提交。新版本重新审核。
7. pending、submitting 或 unknown 只查原任务，planned 仅按原授权和参数重新预览后补交。retired 是上游失效且从未提交的旧计划，不恢复。完成后 canvas_status 传 verify=true 和 reopen=true 核验，报告画布链接与实耗。将通过的可用素材保存到本地并核对后更新素材映射，保留工程和历史版本。未下载到本地的内容标明仍依赖平台。
