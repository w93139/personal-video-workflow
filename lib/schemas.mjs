import { assetTypes } from './assets.mjs'
import { z } from 'zod'
import { imageModels,videoModels } from './canvas.mjs'
const key=z.string().trim().regex(/^[\p{L}\p{N}_-]{1,80}$/u)
const run=key.describe('本次任务的稳定编号，由 Agent 随机生成。重试和续查必须沿用。')
const nodeId=z.string().regex(/^[A-Za-z0-9_-]{1,120}$/)
const otherReserve=z.number().min(0).max(2000).default(0).describe('后续未提交镜头预留积分，与本批及在途一起计入预算。')
const revisionQuote=z.string().regex(/^[0-9a-f]{64}$/).optional().describe('返工提交需传本批 preview 返回的 revisionQuote，参数和预留须一致。')
const basic={key:key.describe('为每个输出指定唯一的稳定短名。重试时不要改名。'),
  label:z.string().trim().min(1).max(64).optional(),prompt:z.string().trim().min(1).max(3500),
  ratio:z.enum(['9:16','16:9','1:1','4:3','3:4']).default('9:16'),
  revisionOf:key.optional().describe('返工填同一 run 中审核为 revise 的上一版 key，换新 key，修正提示词或参考，先 preview。'),
  repeat:z.boolean().default(false).describe('仅当用户明确要求同一内容再生成一份时启用，并给出新的 key。')}
const image=z.strictObject({...basic,ratio:basic.ratio.removeDefault().optional(),
  assetType:z.enum(Object.keys(assetTypes)).optional().describe('定妆 character、三视图 turnaround、表情 expression、场景 scene、换机位 scene_view、道具 prop、特效 effect、镜头 storyboard。三视图/表情/换机位需基准参考图。启用后须先审核再引用。'),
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
    generation:z.enum(['2.0','2.5','2.6']).optional().describe('同代比较。未指定沿用原组，锁定型号时自动选择相应代际。1080p 超分需显式锁定。'),
    stage:z.enum(['draft','final']).default('final'),
    priority:z.enum(['balanced','quality','economy']).default('balanced').describe('默认均衡 balanced，质量优先 quality。兼容旧参数 economy。'),
    cases:z.array(recommendation).max(30).default([]).describe('同类 GoodCase 案例的 slug、原帖 sourcePublishedAt 和 recommendedModels。日期未知传 null。'),
    lockedModel:z.enum([...Object.keys(imageModels),...Object.keys(videoModels)]).optional().describe('用户指定时锁定，超支不切换。'),
    seconds:seconds.optional().describe('视频时长，默认 5 秒。'),
    items:z.array(image.omit({model:true,repeat:true})).min(1).max(8).optional().describe('图片需 run 和一批新图，整批比较同一模型。'),
    retests:z.array(retest).max(60).default([]).describe('仅传同类案例的 GoodCase 百分制复测记录，逐条附 slug。')}),
  canvas:z.strictObject({run,title:z.string().trim().min(1).max(80).optional(),
    appendTo:z.string().regex(/^https:\/\/qijing\.kjjhz\.cn\/canvas\/[a-zA-Z0-9_-]{1,100}$/).optional().describe('仅用户明确指定追加时传入已有画布完整链接。省略则新建。'),
    budget:budget.default(100).describe('该次任务的本机预计消耗上限，含在途预留。'),
    resumeLogin:z.boolean().default(false).describe('仅用户确认已登录并交还控制时启用。')}),
  generate_images:z.strictObject({run,otherReserve,revisionQuote,items:z.array(image).min(1).max(8),preview:z.boolean().default(false).describe('只估算和校验，不写入不生成。')}),
  generate_video:z.strictObject({run,otherReserve,revisionQuote,...basic,firstFrame:nodeId.optional(),
    lastFrame:nodeId.optional().describe('配合 firstFrame 控制尾帧。'),
    referenceImages:z.array(nodeId).min(1).max(30).optional().describe('多参模式按图片1、图片2顺序传入节点 ID。不能与首尾帧混用。2.0 最多9张，2.5 最多30张。'),seconds:seconds.default(5),
    model:z.enum(Object.keys(videoModels)).default('Seedance 2.0'),audio:z.boolean().default(true),preview:z.boolean().default(false)}),
  review_media:z.strictObject({run,key,times:z.array(z.number().nonnegative().max(16)).min(1).max(12).optional().describe('视频自选抽帧时间（秒），递增。省略取首尾及中间帧。')}),
  record_review:z.strictObject({run,key,reviewId:z.string().regex(/^[a-f0-9]{32}$/),decision:z.enum(['pass','revise']),
    notes:z.string().trim().min(1).max(1200).describe('实际看到的画面依据，返工写出问题时间和修正方向。')}),
  canvas_status:z.strictObject({run:run.optional(),verify:z.boolean().default(false).describe('检查媒体实际解码、播放、时长和连线。'),
    previews:z.boolean().default(false).describe('核验并按任务顺序返回至多八张小图，方便选择分镜。'),
    reopen:z.boolean().default(false).describe('全部生成完成后，在 MCP 专用页重新打开画布，检查节点与连线实际显示。'),
    resumeLogin:z.boolean().default(false).describe('仅用户已确认交还控制时启用。')})
}
export const descriptions={
  rank_models:'均衡或质量模式只读排序。传入 GoodCase cases 和 retests，按原帖时间、版本发布和可比复测解释选型。视频可离线，图片需 run 和 items 询价。提交前仍需 preview。',
  canvas:'新建一个奇镜画布，或按明确指定的完整地址追加。使用新 run 创建，已有 run 只恢复。返回链接、账号、项目费用和可引用节点。',
  generate_images:'生成图片或用 assetType 建立可审核复用的资产。每项有独立 key 和可选参考节点。相同调用只补未提交项。结果不明时查状态，不可换 key 重提。',
  generate_video:'支持首帧、首尾帧、有序多图参考三种模式，默认 720p。Seedance 2.5 超分1080p 自动从 480p 超分，费用按实际后扣。相同 key 不重提，preview 只预估。',
  review_media:'取指定完成素材的大图或多时间点视频帧及原始要求，返回本机审核编号。只抽画面，不判分、不检查音频、不扣生成积分。',
  record_review:'助手实际看图后记录视觉审核 pass 或 revise，保留原版。此操作不生成。需重做时用原生成工具传 revisionOf 和新 key，先 preview。',
  canvas_status:'省略 run 列出本机最近任务。指定 run 从奇镜查询任务、费用与画布，回填本工具新增节点，不会提交生成。最终用 verify 检查媒体。'
}
