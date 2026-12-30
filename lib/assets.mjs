import { videoModels } from './canvas.mjs'

// Templates are expanded once, before estimating, signing and staging a node.
export const assetTypes={
  face:['人物定脸','单人面部基准照，平视自然神态，均匀中性光，五官、发际线、轮廓清晰，纯净背景，无拼图、文字、遮挡或强特效。','3:4'],
  character:['角色定妆','单一角色的全身定妆照。头脚完整、脸清楚，呈现轮廓、发型、服装层次、材质与随身配件。背景简洁，不做拼图。','9:16'],
  turnaround:['角色三视图','第一张参考图是身份基准。纯白背景，恰好三个等大的全身视图从左至右并排：正面、朝右的正侧面、背面。自然直立，头顶和足底对齐，不裁切不遮挡。三视图的脸、身材、发型、服装、左右配饰、光线和画风一致。不添加头像、标尺、文字或分格。','16:9'],
  expression:['表情设定','锁定第一张参考图的五官、脸型、发型与服饰。在相同机位、焦距及光线下呈现指定表情的面部近景，留出完整下颌和发际线，无文字。','16:9'],
  scene:['场景空镜','单幅无人场景全景，建立空间尺度、出入口、前中后景、地标和主光方向，留出演员动线。不要人物、人影、拼图或字幕。','16:9'],
  scene_view:['场景换机位','第一张参考图是场景空间基准。在同一空间依指定机位拍一张无人空镜，保持建筑结构、物件位置、尺度、光源的世界方位和材质一致。不可简单镜像，不要分格或字幕。','16:9'],
  prop:['道具设定','单件道具完整展示，清晰可辨轮廓、结构、磨损、材质、颜色和关键标记。背景简洁，无遮挡，无额外物件或说明文字。','1:1'],
  effect:['特效设定','单幅特效造型参考。明确轮廓、发光核心、色彩层次、粒子形态和运动方向，边缘可辨，避免遮挡关键信息及附加字幕。','16:9'],
  storyboard:['镜头关键帧','单幅完整电影画面。按参考图各自的用途保持角色、场景、道具及特效连续。三视图只作身份参考，不复制排版或增加角色。保留动作空间，无分格、无字幕。','16:9']
}
export function prepareImage(item) {
  const type=item.assetType
  if (!type) return {...item,ratio:item.ratio??'9:16'}
  const [name,instruction,ratio]=assetTypes[type]
  if (['turnaround','expression','scene_view'].includes(type)&&!item.references.length) throw Error(name+'需要第一张基准参考图。')
  if (type==='turnaround'&&item.ratio&&item.ratio!=='16:9') throw Error('三视图请使用 16:9 横幅。')
  const prompt=instruction+'\n'+item.prompt
  if (prompt.length>3500) throw Error('加上资产模板后超过 3500 字，请缩短描述。')
  return {...item,prompt,ratio:item.ratio??ratio,label:item.label||[...name+' · '+item.key].slice(0,64).join('')}
}
export function videoInput(item) {
  const {firstFrame,lastFrame,referenceImages}=item
  if (referenceImages) {
    if (firstFrame||lastFrame) throw Error('多图参考与首尾帧分开使用，避免参考图被忽略。')
    const max=videoModels[item.model].maxRefs??9
    if (referenceImages.length>max) throw Error('当前型号最多支持 '+max+' 张参考图。')
    return {mode:'allref',refs:referenceImages}
  }
  if (!firstFrame) throw Error('请提供首帧或有序参考图。')
  return lastFrame?{mode:'keyframes',refs:[firstFrame,lastFrame]}:{mode:'img2video',refs:[firstFrame]}
}
export function inputOf(j) {
  if (j.source==='upload') return {source:'upload',key:j.key,label:j.label,assetType:j.assetType,assetId:j.assetId,dimensions:j.dimensions}
  const base={key:j.key,label:j.label,...j.spec,...(j.assetId?{assetId:j.assetId}:{}),...(j.shotId?{shotId:j.shotId}:{}),...(j.revisionOf?{revisionOf:j.revisionOf}:{})}
  if (j.kind==='image') return {...base,...(j.assetType?{assetType:j.assetType,prompt:j.brief}:{}),references:j.refs}
  if (j.mode==='allref') return {...base,referenceImages:j.refs}
  return {...base,firstFrame:j.refs[0],...(j.mode==='keyframes'?{lastFrame:j.refs[1]}:{})}
}
