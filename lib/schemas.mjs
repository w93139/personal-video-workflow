import { assetTypes } from './assets.mjs'
import { z } from 'zod'
import { imageModels,videoModels } from './canvas.mjs'
import { reminders,states,technical } from './badcases.mjs'
const key=z.string().trim().regex(/^[\p{L}\p{N}_-]{1,80}$/u)
const run=key.describe('本次任务的稳定编号，由 Agent 随机生成。重试和续查必须沿用。')
const nodeId=z.string().regex(/^[A-Za-z0-9_-]{1,120}$/)
const otherReserve=z.number().min(0).max(2000).default(0).describe('后续未提交镜头预留积分，与本批及在途一起计入预算。')
const revisionQuote=z.string().regex(/^[0-9a-f]{64}$/).optional().describe('返工提交需传本批 preview 返回的 revisionQuote，参数和预留须一致。')
const note=z.string().trim().min(1).max(2000)
const issue=z.strictObject({
  category:z.enum(Object.keys(reminders)),
  atSeconds:z.number().nonnegative().max(16).optional().describe('仅视频，填实际问题发生的秒数。'),
  keep:z.string().trim().min(1).max(400).optional().describe('本次返工需要保留的内容。'),
  change:z.string().trim().min(1).max(400).optional().describe('仅修正已观察到或用户明确指出的问题。')
}).optional().describe('退回或否决时可标注具体问题。缺少依据时留空。')
const payment={
  quoteId:z.string().regex(/^[0-9a-f]{64}$/).optional().describe('提交时回传最近一次同批 preview 的 quoteId。'),
  authorization:note.optional().describe('提交时记录本批适用的用户费用授权原话，不能使用模型推荐或审核意见代替。')
}
const productionPlan=z.strictObject({
  script:note,style:note,confirmation:note.describe('用户确认剧本和美术方向的原话。'),
  assets:z.array(z.strictObject({id:key,type:z.enum(['character','scene','prop','effect']),
    faceId:key.optional().describe('角色造型必填。同一人物的不同造型共用 faceId。'),multiAngle:z.boolean().optional()})).min(1).max(500),
  shots:z.array(z.strictObject({id:key,needs:z.array(key).min(1).max(8),complexAction:z.boolean()})).min(1).max(500),
  highCost:z.boolean(),pilotShot:key.optional().describe('复杂动作或高成本项目必填，先验收该镜头。')
})
const basic={shotId:key.optional().describe('正式分镜或视频的计划镜号。'),key:key.describe('为每个输出指定唯一的稳定短名。重试时不要改名。'),
  label:z.string().trim().min(1).max(64).optional(),prompt:z.string().trim().min(1).max(3500),
  ratio:z.enum(['9:16','16:9','1:1','4:3','3:4']).default('9:16'),
  revisionOf:key.optional().describe('返工填同一 run 中审核为 revise 的上一版 key，换新 key，修正提示词或参考，先 preview。'),
  repeat:z.boolean().default(false).describe('仅当用户明确要求同一内容再生成一份时启用，并给出新的 key。')}
const image=z.strictObject({...basic,assetId:key.optional().describe('正式资产编号。定脸填 faceId，造型及其衍生图填对应造型 id。'),ratio:basic.ratio.removeDefault().optional(),
  assetType:z.enum(Object.keys(assetTypes)).optional().describe('定脸 face、定妆 character、三视图 turnaround、表情 expression、场景 scene、换机位 scene_view、道具 prop、特效 effect、镜头 storyboard。三视图/表情/换机位需基准参考图。启用后须先审核再引用。'),
  model:z.enum(Object.keys(imageModels)).default('GPT-Image-2.5 Flare'),
  quality:z.enum(['low','medium','high','max']).default('medium'),size:z.enum(['1K','2K']).default('1K'),
  references:z.array(nodeId).max(8).default([]).describe('同一画布中已完成图片的节点 ID，按引用顺序给出。')})
const seconds=z.number().int().min(4).max(15)
const budget=z.number().positive().max(2000)
const slug=z.string().regex(/^[a-zA-Z0-9_-]{1,240}$/)
const recommendation=z.strictObject({slug,sourcePublishedAt:z.union([z.iso.datetime({offset:true}),z.iso.date()]).nullish(),
  recommendedModels:z.array(z.string().trim().min(1).max(100)).max(20)})
const retest=z.strictObject({slug,model:z.string().min(1).max(100),
  testedAt:z.string().datetime({offset:true}),status:z.string().max(40),automaticOnly:z.boolean(),finalScore:z.number().min(0).max(100)})
export const schemas={
  rank_models:z.strictObject({kind:z.enum(['image','video']),run:run.optional(),
    budget:budget.optional().describe('仅无 run 的视频规划可传，默认 100。有 run 时沿用原预算。'),
    otherReserve:z.number().min(0).max(2000).default(0).describe('尚未记账的其他步骤预留，不重复计入已有任务。'),
    generation:z.enum(['2.0','2.5','2.6']).optional().describe('同代比较。未指定型号或代际时视频默认 HappyWan，图片默认 2.5，锁定型号时自动选择相应代际。1080p 超分需显式锁定。'),
    stage:z.enum(['draft','final']).default('final'),
    priority:z.enum(['balanced','quality','economy']).default('balanced').describe('默认均衡 balanced，质量优先 quality。兼容旧参数 economy。'),
    cases:z.array(recommendation).max(30).default([]).describe('同类 GoodCase 案例的 slug、原帖 sourcePublishedAt 和 recommendedModels。日期未知传 null。'),
    lockedModel:z.enum([...Object.keys(imageModels),...Object.keys(videoModels)]).optional().describe('用户指定时锁定，超支不切换。'),
    seconds:seconds.optional().describe('视频时长，默认 5 秒。'),
    items:z.array(image.omit({model:true,repeat:true})).min(1).max(8).optional().describe('图片需 run 和一批新图，整批比较同一模型。'),
    retests:z.array(retest).max(60).default([]).describe('仅传同类案例的 GoodCase 百分制复测记录，逐条附 slug。')}),
  canvas:z.strictObject({run,
    episodeId:nodeId.optional().describe('追加已分集的画布时锁定目标分集。多集必须指定，不能从当前页面猜测。'),
    workflowMode:z.enum(['explore','production']).optional().describe('新任务必须指定。探索 explore，正式制作 production。'),
    plan:productionPlan.optional(),title:z.string().trim().min(1).max(80).optional(),
    appendTo:z.string().regex(/^https:\/\/qijing\.kjjhz\.cn\/canvas\/[a-zA-Z0-9_-]{1,100}$/).optional().describe('仅用户明确指定追加时传入已有画布完整链接。省略则新建。'),
    budget:budget.optional().describe('新任务明确给出本机预算上限，含在途预留。'),
    resumeLogin:z.boolean().default(false).describe('仅用户确认已登录并交还控制时启用。')}),
  generate_images:z.strictObject({run,otherReserve,revisionQuote,...payment,items:z.array(image).min(1).max(8),preview:z.boolean().default(false).describe('只估算和校验，不写入不生成。')}),
  generate_video:z.strictObject({run,otherReserve,revisionQuote,...payment,...basic,firstFrame:nodeId.optional(),
    lastFrame:nodeId.optional().describe('配合 firstFrame 控制尾帧。'),
    referenceImages:z.array(nodeId).min(1).max(50).optional().describe('多参模式按图片1、图片2顺序传入节点 ID。不能与首尾帧混用。HappyWan 最多50张，Seedance 2.0 最多9张，2.5 最多30张。'),seconds:seconds.default(5),
    model:z.enum(Object.keys(videoModels)).optional().describe('新视频默认 HappyWan 标准版。已有编号省略时沿用原型号。'),audio:z.boolean().default(true),preview:z.boolean().default(false)}),
  review_media:z.strictObject({run,key,times:z.array(z.number().nonnegative().max(16)).min(1).max(12).optional().describe('视频自选抽帧时间（秒），递增。省略取首尾及中间帧。')}),
  record_review:z.strictObject({run,key,reviewId:z.string().regex(/^[a-f0-9]{32}$/),decision:z.enum(['pass','revise']),issue,
    notes:z.string().trim().min(1).max(1200).describe('实际看到的画面依据，返工写出问题时间和修正方向。')}),
  record_decision:z.strictObject({run,decision:z.enum(['approve','reject']),userQuote:note.describe('仅记录用户对所列版本的明确原话。'),
    versions:z.array(z.strictObject({key,issue,reviewId:z.string().regex(/^[a-f0-9]{32}$/).optional().describe('选定时填对应 pass 的 reviewId。')})).min(1).max(100)}),
  badcases:z.strictObject({run,scope:z.enum(['project','account']).default('project').describe('默认本项目明细，account 仅汇总该任务同一账号的本机记录。'),
    source:z.enum(['visual','preference','technical']).optional(),category:z.enum([...Object.keys(reminders),...technical]).optional(),
    state:z.enum(states).optional(),shotId:key.optional(),kind:z.enum(['image','video']).optional(),
    model:z.enum([...Object.keys(imageModels),...Object.keys(videoModels)]).optional(),
    offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(50).default(20)}),
  import_reference:z.strictObject({run,key,file:z.string().regex(/^[\p{L}\p{N}_-]{1,60}\.(png|jpe?g)$/iu).describe('本机个人 MCP 专用 references 目录的单张 PNG 或 JPEG 文件名，不接受路径或网址。'),
    label:z.string().trim().min(1).max(64).optional(),assetType:z.enum(['face','scene','prop','effect']).optional(),assetId:key.optional(),
    preview:z.boolean().default(true),uploadId:z.string().regex(/^[a-f0-9]{64}$/).optional(),
    authorization:note.optional().describe('仅本次指定文件和目标画布的用户上传授权原话。')}),
  download_asset:z.strictObject({run,key}),
  finish_production:z.strictObject({run,clips:z.array(key).min(1).max(500).describe('按计划顺序选定每镜正式视频 key。'),
    continuity:note.describe('连续播放后记录动作、光向、接点检查。'),audio:note.describe('试听结论或无声设计。'),exportCheck:note.describe('本地成片时长、画幅、音轨及结尾核验记录。')}),
  canvas_status:z.strictObject({run:run.optional(),
    progressOnly:z.boolean().default(false).describe('只查队列和项目消耗，更新本机进度，不写画布、不催转存。省略 run 时核对最多十个仍有未结任务的项目。'),
    query:z.string().trim().min(1).max(200).optional().describe('只查本机全部历史，按项目名、画布编号、链接或任务编号匹配。不能与 run 或联网选项一起使用。'),
    verify:z.boolean().default(false).describe('检查媒体实际解码、播放、时长和连线。'),
    previews:z.boolean().default(false).describe('核验并按任务顺序返回至多八张小图，方便选择分镜。'),
    reopen:z.boolean().default(false).describe('全部生成完成后，在 MCP 专用页重新打开画布，检查节点与连线实际显示。'),
    resumeLogin:z.boolean().default(false).describe('仅用户已确认交还控制时启用。')})
}
export const descriptions={
  badcases:'只读本机退回、否决和技术记录，按版本跟踪返工及复核。跨项目只给同账号分类统计。记录不能授权生成。',
  download_asset:'按原任务和版本取回一份已完成的图片或视频，核对媒体并保存到本机影片目录，校验相同文件后复用。不接受网址或自定义路径，不上传。',
  import_reference:'导入一张用户指定且允许上传的参考图，输入与处理后各不超过 8 MiB。默认只预览，实际导入需 preview=false、uploadId 和授权。回执不明不重传，导入后先审核。',
  rank_models:'均衡或质量模式只读排序。传入 GoodCase cases 和 retests，按原帖时间、版本发布和可比复测解释选型。视频可离线，图片需 run 和 items 询价。提交前仍需 preview。',
  canvas:'新任务必须给 workflowMode 和 budget，production 同时提供 plan。新建一个奇镜画布，或按明确指定的完整地址追加。使用新 run 创建，已有 run 只恢复。返回链接、账号、项目费用和可引用节点。',
  generate_images:'生成图片或用 assetType 建立可审核复用的资产。每项有独立 key 和可选参考节点。相同调用只补未提交项。结果不明时查状态，不可换 key 重提。',
  generate_video:'支持首帧、首尾帧、有序多图参考三种模式，默认 HappyWan 标准版 720p。Seedance 2.5 超分1080p 自动从 480p 超分，费用按实际后扣。相同 key 不重提，preview 只预估。',
  review_media:'取指定完成素材的大图或多时间点视频帧及原始要求，返回本机审核编号。只抽画面，不判分、不检查音频、不扣生成积分。',
  record_review:'助手实际看图后记录视觉审核 pass 或 revise，保留原版。此操作不生成。需重做时用原生成工具传 revisionOf 和新 key，先 preview。',
  record_decision:'按用户原话选定或否决具体版本。选定需通过视觉审核。换版仅暂停受影响的引用，不会生成。禁止自行推断用户已确认。',
  finish_production:'逐镜审片后复核所选视频与依赖，重开验收画布，记录人工声画及导出结论。不会自动剪辑或发布。',
  canvas_status:'query 或无参数仅查本机。只查进度用 progressOnly，恢复对话先核对未结任务。需要回填时单传 run，检查云端并同步原节点，不会提交生成。最终用 verify 检查媒体。'
}
